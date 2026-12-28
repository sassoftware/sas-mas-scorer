// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { Suspense, useState, useCallback, useEffect, useMemo, useRef } from 'react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import { Module, Step, ModuleSource, getModuleType } from '../../types';
import { Card, CardHeader, CardBody, CardFooter } from '../common/Card';
import { Button } from '../common/Button';
import { Alert } from '../common/Alert';
import { Loading } from '../common/Loading';
import { lazyView } from '../common/lazyView';
import { PageHeader } from '../layout/Layout';
import { InputForm } from './InputForm';
import { OutputDisplay } from './OutputDisplay';
import { FileUpload } from './FileUpload';
import { CasTableScore, CasTableTestInfo } from './CasTableScore';
import { BatchResults, type BatchResultsProps, type RetryOutcome } from './BatchResults';
import { BatchProgressCard } from './BatchProgressCard';
import {
  BatchProgress,
  BatchResult,
  BatchStats,
  BreakerTrip,
  CircuitBreaker,
  MAX_TRANSIENT_RETRIES,
  ThroughputMeter,
  backoffDelay,
  computeBatchStats,
  emptyProgress,
  isTransientFailure,
  sleep,
} from './batchRunner';
import { CasUploadDialog } from './CasUploadDialog';
import { SaveRecordsDialog } from '../trace/SaveRecordsDialog';
import { SaveScenarioDialog } from './SaveScenarioDialog';
import { SaveBatchScenariosDialog } from './SaveBatchScenariosDialog';
import { SaveTestDialog } from './SaveTestDialog';
import { LoadScenarioDialog, ScenarioSelection } from './LoadScenarioDialog';
import { scenarioMismatch } from './scenarioMapping';
import { RunHistory } from './RunHistory';
import { RunRecord, scoringSessionKey, useDraftInputs, useRunHistory } from './scoringSession';
import { useStepExecution } from '../../hooks';
import { getModuleSource, executeStep, buildStepInput, getSasViyaUrl, getDecisionSourceInfo, DecisionSourceInfo, getPublishedModelInfo, PublishedModelInfo, getDecisionSignature, DecisionSignatureVariable } from '../../api';
import { DataGridParamInfo } from './DataGridInputModal';
import { coerceDatagridValue } from '../../utils/datagrid';
import { saveTextFile } from '../../utils/download';
import { checkRow, formatCheckValue, hasExpectation } from '../../utils/expectedValues';
import { findTraceValue, isTraceOutputName, isTraceHelperName } from '../../utils/trace/contract';
import { TracePanel } from '../trace/TracePanel';
import { saveTraceBatch, saveTraceRun, type TraceBatch, type TraceBatchRecord, type TraceRun } from '../../utils/trace/playerStore';
import { useBatchTrace, type BatchTrace } from '../trace/useBatchTrace';

// The trace views under the results; they bring the diagram library, so they load when first shown.
const TraceWorkbench = lazyView(() => import('../trace/TraceWorkbench'));
const BatchSankey = lazyView(() => import('../trace/BatchSankey'));

interface ScorePanelProps {
  module: Module;
  step: Step;
  onBack: () => void;
  onSelectAnotherStep: () => void;
}

type ExecutionMode = 'single' | 'batch' | 'casTable';
type BatchMode = Exclude<ExecutionMode, 'single'>;

// The results of the last run of one batch mode. Each mode keeps its own, so
// switching tabs neither discards a run nor shows it under the other mode.
interface BatchRun {
  results: BatchResult[];
  stats: BatchStats | null;
  /** Outcome of the last "Retry failed rows" on these results */
  retry?: RetryOutcome;
}

// Stable empty values so "no signature" / "no datagrid params" keep their
// identity across renders and do not re-run the consumers' effects.
const EMPTY_SIGNATURE: DecisionSignatureVariable[] = [];
const EMPTY_DATAGRID_PARAMS: Record<string, DataGridParamInfo> = {};
const EMPTY_BATCH_RUN: BatchRun = { results: [], stats: null };
const EMPTY_BATCH_RESULTS: BatchResult[] = [];

/** useBatchTrace with a stable identity, for the memoised BatchResults. */
const useStableBatchTrace = (sourceURI: string | null, results: BatchResult[]): BatchTrace => {
  const { traced, aggregate, graph, loading, error } = useBatchTrace(sourceURI, results);
  return useMemo(
    () => ({ traced, aggregate, graph, loading, error }),
    [traced, aggregate, graph, loading, error]
  );
};

/** The traced rows of a batch on the decision, for BatchResults. */
const pathsRenderer = (batch: TraceBatch | null): BatchResultsProps['renderPaths'] =>
  batch ? (play, backToTable, openInsideSankey) => (
    <Suspense fallback={<Loading size="small" message="Loading the diagram…" />}>
      <TraceWorkbench
        sourceURI={batch.sourceURI}
        batch={batch}
        bare
        playRequest={play}
        onBackToTable={backToTable}
        onOpenInsideSankey={openInsideSankey}
      />
    </Suspense>
  ) : undefined;

/** The traced rows of a batch as a Sankey, for BatchResults. */
const sankeyRenderer = (batch: TraceBatch | null, { aggregate, graph }: BatchTrace): BatchResultsProps['renderSankey'] =>
  batch && aggregate && graph ? (focus) => (
    <Suspense fallback={<Loading size="small" message="Loading the Sankey…" />}>
      <BatchSankey batch={batch} aggregate={aggregate} graph={graph} focus={focus} />
    </Suspense>
  ) : undefined;

// The trace output and its working variables are shown by the Trace card.
const hideTraceOutput = (name: string): boolean => isTraceOutputName(name) || isTraceHelperName(name);

/** A scenario loaded into the form, kept to show its expected values after the run. */
interface LoadedScenarioState {
  id: string;
  name: string;
  expected: Record<string, unknown>;
  /** The scenario's inputs as they would be sent; its expectations apply to a run of exactly these */
  inputsKey: string;
}

// Progress is published at most this often during a batch, so a very large
// run does not re-render the panel once per scored row.
const PROGRESS_INTERVAL_MS = 100;

const EXECUTION_MODES: { mode: ExecutionMode; label: string }[] = [
  { mode: 'single', label: 'Single Execution' },
  { mode: 'batch', label: 'Parallel (File Upload)' },
  { mode: 'casTable', label: 'Parallel (CAS Table)' },
];

export const ScorePanel: React.FC<ScorePanelProps> = ({
  module,
  step,
  onBack,
  onSelectAnotherStep,
}) => {
  // The form, kept as a session draft per server + module + step, and the
  // step's run history (both in this browser tab only; see scoringSession.ts)
  const sessionKey = useMemo(() => scoringSessionKey(module.id, step.id), [module.id, step.id]);
  const inputNames = useMemo(() => (step.inputs ?? []).map(p => p.name), [step.inputs]);
  const formParameters = useMemo(() => step.inputs ?? [], [step.inputs]);
  const outputParameters = useMemo(() => step.outputs ?? [], [step.outputs]);
  const {
    values: inputValues,
    setValues: setInputValues,
    restored: draftRestored,
    dismissRestored: dismissDraftRestored,
  } = useDraftInputs(sessionKey, inputNames);
  const { runs: runHistory, record: recordRun, clear: clearRunHistory } = useRunHistory(sessionKey);
  // A short note about what just filled the form (draft, scenario, history)
  const [inputNotice, setInputNotice] = useState<string | null>(null);
  const [loadedScenario, setLoadedScenario] = useState<LoadedScenarioState | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [sourceData, setSourceData] = useState<ModuleSource | null>(null);
  const [loadingSource, setLoadingSource] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [showApiCall, setShowApiCall] = useState(false);
  const [apiCodeLanguage, setApiCodeLanguage] = useState<'python' | 'javascript' | 'sas'>('python');
  const [apiCodeMode, setApiCodeMode] = useState<'single' | 'parallel'>('single');

  // Batch execution state
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('single');
  // Modes opened so far. A batch mode is mounted on first visit (the CAS one
  // loads the server catalogue on mount) and then kept mounted but hidden, so
  // its file, sheet, delimiter, table and mapping survive a look elsewhere.
  const [visitedModes, setVisitedModes] = useState<ReadonlySet<ExecutionMode>>(
    () => new Set<ExecutionMode>(['single'])
  );
  const [batchRuns, setBatchRuns] = useState<Record<BatchMode, BatchRun>>({
    batch: EMPTY_BATCH_RUN,
    casTable: EMPTY_BATCH_RUN,
  });
  // The batch mode whose run is in progress (one at a time), or null
  const [runningBatchMode, setRunningBatchMode] = useState<BatchMode | null>(null);
  const batchExecuting = runningBatchMode !== null;
  const [batchProgress, setBatchProgress] = useState<BatchProgress>(() => emptyProgress(0));
  // A fresh run, or "Retry failed rows" on the last one
  const [batchPhase, setBatchPhase] = useState<'run' | 'retry'>('run');
  // Set while the circuit breaker holds the running batch
  const [breakerTrip, setBreakerTrip] = useState<BreakerTrip | null>(null);
  // Releases a paused batch: 'continue' resumes it, 'stop' ends it
  const resumeBatchRef = useRef<((choice: 'continue' | 'stop') => void) | null>(null);
  const batchAbortRef = useRef(false);
  // Aborts the HTTP requests of the running batch; fired only on unmount.
  const batchAbortControllerRef = useRef<AbortController | null>(null);
  // Parallel requests of each mode's last run, reused by "Retry failed rows"
  const lastConcurrencyRef = useRef<Record<BatchMode, number>>({ batch: 2, casTable: 2 });
  const [showCasUpload, setShowCasUpload] = useState(false);
  const [saveRecordsMode, setSaveRecordsMode] = useState<BatchMode | null>(null);
  const [showSaveScenario, setShowSaveScenario] = useState(false);
  const [showLoadScenario, setShowLoadScenario] = useState(false);
  const [showBatchScenarios, setShowBatchScenarios] = useState(false);
  const [selectedBatchIndices, setSelectedBatchIndices] = useState<number[]>([]);
  const [showSaveTest, setShowSaveTest] = useState(false);
  const [casTableTestInfo, setCasTableTestInfo] = useState<CasTableTestInfo | null>(null);

  // Decision/Model metadata for CAS upload columns
  const [decisionInfo, setDecisionInfo] = useState<DecisionSourceInfo | null>(null);
  const [modelInfo, setModelInfo] = useState<PublishedModelInfo | null>(null);
  // The decision's variable signature, loaded once and passed to every child
  // that needs it instead of each dialog refetching it on open.
  const [decisionSignature, setDecisionSignature] =
    useState<DecisionSignatureVariable[]>(EMPTY_SIGNATURE);
  // Bumped to re-run the one signature fetch after a failure; the ref records
  // whether the last attempt failed, so a retry only fires when it can help.
  const [signatureAttempt, setSignatureAttempt] = useState(0);
  const signatureFailedRef = useRef(false);
  const moduleType = useMemo(() => getModuleType(module), [module]);

  const sourceURI = useMemo(() => {
    return module.properties?.find(p => p.name === 'sourceURI')?.value ?? null;
  }, [module.properties]);

  const sourceLink = useMemo(() => {
    if (!sourceURI) return null;
    const baseUrl = getSasViyaUrl();
    if (sourceURI.startsWith('/decisions/flows/')) {
      const match = sourceURI.match(/\/decisions\/flows\/([a-f0-9-]+)/);
      if (match) return `${baseUrl}/SASDecisionManager/decisions/${match[1]}`;
    }
    if (sourceURI.startsWith('/modelRepository/models/')) {
      const match = sourceURI.match(/\/modelRepository\/models\/([a-f0-9-]+)/);
      if (match) {
        const versionSuffix = modelInfo?.modelVersionId ? `/versions/${modelInfo.modelVersionId}` : '';
        return `${baseUrl}/SASModelManager/models/${match[1]}${versionSuffix}`;
      }
    }
    return null;
  }, [sourceURI, modelInfo]);

  useEffect(() => {
    if (moduleType !== 'Decision' || !sourceURI) {
      setDecisionInfo(null);
      return;
    }
    getDecisionSourceInfo(sourceURI)
      .then(setDecisionInfo)
      .catch(() => setDecisionInfo(null));
  }, [moduleType, sourceURI]);

  useEffect(() => {
    if (moduleType !== 'Model') {
      setModelInfo(null);
      return;
    }
    getPublishedModelInfo(module.name)
      .then(setModelInfo)
      .catch(() => setModelInfo(null));
  }, [moduleType, module.name]);

  // The decision signature is fetched ONCE here and handed to every child that
  // needs it (the three Save dialogs and Load Scenario); each of them used to
  // refetch the same document on open.
  useEffect(() => {
    if (moduleType !== 'Decision' || !sourceURI) {
      signatureFailedRef.current = false;
      setDecisionSignature(EMPTY_SIGNATURE);
      return;
    }
    let cancelled = false;
    getDecisionSignature(sourceURI)
      .then(signature => {
        if (cancelled) return;
        signatureFailedRef.current = false;
        setDecisionSignature(signature);
      })
      .catch(() => {
        // Best-effort: the dialogs fall back to stripping the MAS '_' suffix.
        // The flag lets the next dialog open try again (see below).
        if (cancelled) return;
        signatureFailedRef.current = true;
        setDecisionSignature(EMPTY_SIGNATURE);
      });
    return () => {
      cancelled = true;
    };
  }, [moduleType, sourceURI, signatureAttempt]);

  // Retry hook for the Save/Load dialogs. Now that the signature is fetched
  // once per visit instead of once per dialog open, a single transient
  // failure would otherwise leave every dialog on the '_'-stripping fallback
  // for the whole session — a decision variable "Cylinders" would silently
  // save as "cylinders". Opening a dialog re-attempts the fetch, which is
  // what the per-dialog fetches used to give us for free.
  const retryDecisionSignature = useCallback(() => {
    if (signatureFailedRef.current) setSignatureAttempt(n => n + 1);
  }, []);

  // Resolve which MAS input params are decision datagrids, and their declared
  // columns (dataGridExtension) and row cap (dataGridMaxRowCount) if any.
  // MAS lowercases decision variable names and appends a trailing '_'.
  const datagridParams = useMemo<Record<string, DataGridParamInfo>>(() => {
    const gridVars = decisionSignature.filter(
      v => v.dataType?.toLowerCase() === 'datagrid' && v.direction !== 'output'
    );
    if (gridVars.length === 0) return EMPTY_DATAGRID_PARAMS;

    const byLower = new Map(gridVars.map(v => [v.name.toLowerCase(), v]));
    const map: Record<string, DataGridParamInfo> = {};
    for (const param of step.inputs ?? []) {
      const masName = param.name.toLowerCase();
      const match = byLower.get(masName)
        ?? (masName.endsWith('_') ? byLower.get(masName.slice(0, -1)) : undefined);
      if (match) {
        map[param.name] = {
          columns: match.dataGridExtension?.length
            ? match.dataGridExtension.map(c => ({
                name: c.name,
                dataType: c.dataType,
                length: c.length,
              }))
            : null,
          maxRows: match.dataGridMaxRowCount ?? null,
        };
      }
    }
    return map;
  }, [decisionSignature, step.inputs]);

  const moduleVersion = useMemo(() => {
    if (moduleType === 'Decision' && decisionInfo) {
      return `${decisionInfo.majorRevision}.${decisionInfo.minorRevision}`;
    }
    if (moduleType === 'Model' && modelInfo) {
      return modelInfo.modelVersionId;
    }
    return `${module.revision}`;
  }, [moduleType, decisionInfo, modelInfo, module.revision]);

  const { output, executing, error, executionTime, outputInputValues, executeWithValues, reset } =
    useStepExecution(module.id, step.id);

  // The results on screen belong to the inputs captured with the run
  // (outputInputValues), not to the live form. Compared as they would be
  // sent (buildStepInput sends `value ?? null` per input), so re-typing the
  // same value or an auto-fill to identical values is not a change. The trace
  // level is left out: it changes how much is traced, not the results.
  const sentInputsKey = useCallback(
    (values: Record<string, unknown>) =>
      JSON.stringify(formParameters.map(p => values[p.name] ?? null)),
    [formParameters]
  );
  const inputsChangedSinceRun = useMemo(
    () => !!output && !!outputInputValues && sentInputsKey(outputInputValues) !== sentInputsKey(inputValues),
    [output, outputInputValues, inputValues, sentInputsKey]
  );
  // A failed re-run keeps the last good result on screen, marked and labelled
  const lastRunFailed = !!output && !!error;
  const outputStale = inputsChangedSinceRun || lastRunFailed;

  // Announced after a run; emptied while one runs, so an equal result is read again
  const runNote = useMemo(() => {
    if (!output || executing || error) return '';
    if (output.executionState === 'timedOut') return 'The score timed out. Results may not be available.';
    if (output.executionState === 'submitted') return 'The score was submitted. Results are not available yet.';
    if (output.executionState !== 'completed') return '';
    const count = (output.outputs ?? []).filter(o => !hideTraceOutput(o.name)).length;
    return `Score completed, ${count} output${count === 1 ? '' : 's'}` +
      `${executionTime ? `, ${executionTime.toFixed(0)} ms` : ''}.`;
  }, [output, executing, error, executionTime]);

  // Every Single Execution run goes through here and is added to the run
  // history (under the step it ran on, even if the user has moved on)
  const runValues = useCallback(async (values: Record<string, unknown>) => {
    const runKey = sessionKey;
    const sent = { ...values };
    const at = Date.now();
    const start = performance.now();
    try {
      const result = await executeWithValues(step, sent);
      recordRun({
        at,
        inputs: sent,
        outputs: (result.outputs ?? []).map(o => ({ name: o.name, value: o.value })),
        executionState: result.executionState,
        latencyMs: performance.now() - start,
      }, runKey);
    } catch (err) {
      // The error itself is shown by the hook
      if (axios.isCancel(err)) return;
      recordRun({
        at,
        inputs: sent,
        outputs: null,
        latencyMs: performance.now() - start,
        error: err instanceof Error ? err.message : 'Execution failed',
      }, runKey);
    }
  }, [sessionKey, step, executeWithValues, recordRun]);

  const handleExecute = useCallback(() => runValues(inputValues), [runValues, inputValues]);

  // Hands the run on screen to the flow player, which opens the decision
  // revision the module was published from.
  const navigate = useNavigate();
  const decisionIdOfSource = sourceURI?.match(/^\/decisions\/flows\/([^/]+)/)?.[1] ?? null;
  const handlePlayTrace = useCallback((outputs: Array<{ name: string; value: unknown }>) => {
    if (!sourceURI || !decisionIdOfSource) return;
    const key = saveTraceRun({
      sourceURI,
      decisionId: decisionIdOfSource,
      moduleName: module.name,
      at: Date.now(),
      inputs: outputInputValues ?? null,
      outputs: outputs.map(o => ({ name: o.name, value: o.value })),
    });
    navigate(`/flows/${encodeURIComponent(decisionIdOfSource)}?trace=${encodeURIComponent(key)}`);
  }, [sourceURI, decisionIdOfSource, module.name, outputInputValues, navigate]);

  // Batches whose rows return a decision trace: their paths, and the way to the flow.
  const fileTrace = useStableBatchTrace(sourceURI ?? null, batchRuns.batch.results);
  const casTrace = useStableBatchTrace(sourceURI ?? null, batchRuns.casTable.results);

  // Hand traced records to the flow page: a batch, or the runs of "Run all scenarios".
  const openBatchFlow = useCallback((records: TraceBatchRecord[], source: string) => {
    if (!sourceURI || !decisionIdOfSource) return;
    const key = saveTraceBatch({
      sourceURI,
      decisionId: decisionIdOfSource,
      moduleName: module.name,
      moduleId: module.id,
      stepId: step.id,
      at: Date.now(),
      source,
      records,
    });
    navigate(`/flows/${decisionIdOfSource}?batch=${key}`);
  }, [sourceURI, decisionIdOfSource, module.name, module.id, step.id, navigate]);

  // A line of the Decision trace card asks the player on this screen for its step.
  const [stepRequest, setStepRequest] = useState<{ nodeId: string; seq: number } | null>(null);

  // The trace views on this screen: the run on display, and each batch's records.
  const hereRun = useMemo<TraceRun | null>(() => {
    const outputs = output?.outputs;
    if (!sourceURI || !decisionIdOfSource || !outputs || !findTraceValue(outputs)) return null;
    return {
      key: '', sourceURI, decisionId: decisionIdOfSource, moduleName: module.name, at: Date.now(),
      inputs: outputInputValues ?? null, outputs: outputs.map(o => ({ name: o.name, value: o.value })),
    };
  }, [output, sourceURI, decisionIdOfSource, module.name, outputInputValues]);

  const hereBatch = useCallback((mode: BatchMode, results: BatchResult[]): TraceBatch | null => {
    if (!sourceURI || !decisionIdOfSource || results.length === 0) return null;
    return {
      key: '', sourceURI, decisionId: decisionIdOfSource, moduleName: module.name, moduleId: module.id, stepId: step.id,
      at: Date.now(),
      source: `${mode === 'batch' ? 'the uploaded file' : 'the CAS table'}, ${results.length.toLocaleString()} row${results.length === 1 ? '' : 's'}`,
      records: results.map(r => ({ row: r.rowIndex + 1, inputs: r.input, outputs: r.output?.outputs ?? null, error: r.error })),
    };
  }, [sourceURI, decisionIdOfSource, module.name, module.id, step.id]);
  const fileResults = batchRuns.batch.results;
  const casResults = batchRuns.casTable.results;
  const fileBatchHere = useMemo(() => (fileTrace.traced ? hereBatch('batch', fileResults) : null), [fileTrace.traced, hereBatch, fileResults]);
  const casBatchHere = useMemo(() => (casTrace.traced ? hereBatch('casTable', casResults) : null), [casTrace.traced, hereBatch, casResults]);

  // Stable props for the two memoised BatchResults
  const renderFilePaths = useMemo(() => pathsRenderer(fileBatchHere), [fileBatchHere]);
  const renderFileSankey = useMemo(() => sankeyRenderer(fileBatchHere, fileTrace), [fileBatchHere, fileTrace]);
  const renderCasPaths = useMemo(() => pathsRenderer(casBatchHere), [casBatchHere]);
  const renderCasSankey = useMemo(() => sankeyRenderer(casBatchHere, casTrace), [casBatchHere, casTrace]);
  const openCasUpload = useCallback(() => setShowCasUpload(true), []);
  const saveFileRecords = useCallback(() => setSaveRecordsMode('batch'), []);
  const saveCasRecords = useCallback(() => setSaveRecordsMode('casTable'), []);

  const handleReset = useCallback(() => {
    setInputValues({});
    setLoadedScenario(null);
    setInputNotice(null);
    dismissDraftRestored();
    reset();
  }, [reset, setInputValues, dismissDraftRestored]);

  // Another step (the panel is not remounted for it) starts without the
  // previous step's scenario or notes
  useEffect(() => {
    setLoadedScenario(null);
    setInputNotice(null);
  }, [sessionKey]);

  // Loading a scenario replaces the form; its expected values are shown with
  // the result of a run of exactly its inputs
  const handleLoadScenario = useCallback((scenario: ScenarioSelection, options?: { run?: boolean }) => {
    setInputValues(scenario.values);
    dismissDraftRestored();
    const mismatch = scenarioMismatch(scenario, step.id);
    if (mismatch) {
      // Its expected values describe a run with inputs this step cannot take
      setLoadedScenario(null);
      setInputNotice(
        `Loaded scenario “${scenario.name}” only partly: ${mismatch} ` +
        'Those inputs were left out, so its expected values are not shown.'
      );
      return;
    }
    const checked = Object.values(scenario.expected).filter(hasExpectation).length;
    setLoadedScenario({
      id: scenario.id,
      name: scenario.name,
      expected: scenario.expected,
      inputsKey: sentInputsKey(scenario.values),
    });
    setInputNotice(
      `Loaded scenario “${scenario.name}”: every input was replaced. ` +
      (checked > 0
        ? `After the run, its ${checked} expected output value${checked === 1 ? '' : 's'} are shown next to the results.`
        : 'It has no expected output values to check.')
    );
    if (options?.run) runValues(scenario.values);
  }, [setInputValues, dismissDraftRestored, sentInputsKey, runValues, step.id]);

  const handleRestoreRun = useCallback((run: RunRecord) => {
    const values: Record<string, unknown> = {};
    for (const name of inputNames) values[name] = run.inputs[name] ?? null;
    setInputValues(values);
    dismissDraftRestored();
    setInputNotice(`Restored the inputs of the run at ${new Date(run.at).toLocaleTimeString()}.`);
  }, [inputNames, setInputValues, dismissDraftRestored]);

  // The loaded scenario's expectations, when the result on screen is a run of its inputs
  const scenarioMatchesOutput = !!loadedScenario && !!output && !!outputInputValues &&
    sentInputsKey(outputInputValues) === loadedScenario.inputsKey;

  const handleClearOutputs = useCallback(() => {
    reset();
  }, [reset]);

  // Toggle source code view
  const handleToggleSource = useCallback(async () => {
    if (showSource) {
      setShowSource(false);
      return;
    }

    // Fetch source if not already loaded
    if (!sourceData) {
      setLoadingSource(true);
      setSourceError(null);
      try {
        const source = await getModuleSource(module.id);
        setSourceData(source);
      } catch (err) {
        setSourceError(err instanceof Error ? err.message : 'Failed to load source code');
      } finally {
        setLoadingSource(false);
      }
    }
    setShowSource(true);
  }, [showSource, sourceData, module.id]);

  // Pre-fill with sample values based on type
  const handleAutoFill = useCallback(() => {
    const sampleValues: Record<string, unknown> = {};

    (step.inputs ?? []).forEach((param) => {
      switch (param.type) {
        case 'decimal':
          sampleValues[param.name] = 0.0;
          break;
        case 'integer':
        case 'bigint':
          sampleValues[param.name] = 0;
          break;
        case 'string':
          sampleValues[param.name] = '';
          break;
        case 'decimalArray':
          sampleValues[param.name] = param.dim ? Array(param.dim).fill(0.0) : [0.0];
          break;
        case 'integerArray':
        case 'bigintArray':
          sampleValues[param.name] = param.dim ? Array(param.dim).fill(0) : [0];
          break;
        case 'stringArray':
          sampleValues[param.name] = param.dim ? Array(param.dim).fill('') : [''];
          break;
        default:
          sampleValues[param.name] = null;
      }
    });

    setInputValues(sampleValues);
  }, [step.inputs, setInputValues]);

  // Batch rows carry datagrid cells as JSON strings (CSV/CAS columns are flat);
  // MAS rejects the string form, so parse them into the native array first
  const normalizeDatagridInputs = useCallback((
    input: Record<string, unknown>
  ): Record<string, unknown> => {
    const gridParamNames = Object.keys(datagridParams);
    if (gridParamNames.length === 0) return input;
    const normalized = { ...input };
    for (const name of gridParamNames) {
      const grid = coerceDatagridValue(normalized[name]);
      if (grid) normalized[name] = grid;
    }
    return normalized;
  }, [datagridParams]);

  // Execute a single row and return the result. A transient failure (429,
  // 502/503/504, no response) is sent again up to MAX_TRANSIENT_RETRIES times
  // with backoff before the row is recorded as failed; Stop ends the retrying.
  const executeRow = useCallback(async (
    rowIndex: number,
    rawInput: Record<string, unknown>,
    signal?: AbortSignal,
    onRetry?: () => void,
    expected?: Record<string, unknown>
  ): Promise<BatchResult | undefined> => {
    const input = normalizeDatagridInputs(rawInput);
    let retries = 0;

    for (;;) {
      const requestStartTime = performance.now();
      try {
        const stepInput = buildStepInput(step, input);
        const output = await executeStep(module.id, step.id, stepInput, { signal });
        const requestEndTime = performance.now();
        return {
          rowIndex,
          input,
          output,
          error: null,
          executionTime: requestEndTime - requestStartTime,
          ...(retries > 0 ? { retries } : {}),
          // Checked once, here, against what MAS returned for this row
          ...(expected ? { expected, check: checkRow(output.outputs, expected) } : {}),
        };
      } catch (err) {
        // An aborted request is the panel unmounting mid-batch, not a scoring
        // failure — return nothing so the row is dropped instead of recorded as
        // an error. Tested before the message is read: a CanceledError's message
        // ("canceled") would otherwise land in the results table.
        if (axios.isCancel(err)) return undefined;
        const requestEndTime = performance.now();
        if (retries < MAX_TRANSIENT_RETRIES && !batchAbortRef.current && isTransientFailure(err)) {
          await sleep(backoffDelay(retries), signal);
          if (signal?.aborted) return undefined;
          retries++;
          onRetry?.();
          continue;
        }
        return {
          rowIndex,
          input,
          output: null,
          error: err instanceof Error ? err.message : 'Unknown error',
          executionTime: requestEndTime - requestStartTime,
          ...(retries > 0 ? { retries } : {}),
          ...(expected ? { expected } : {}),
        };
      }
    }
  }, [module.id, step, normalizeDatagridInputs]);

  // The worker pool shared by a fresh run and "Retry failed rows". Scores
  // `inputs` with `concurrency` workers and returns one slot per input
  // (undefined for a row not reached: Stop, or the panel unmounting). Progress
  // (counts, throughput, time left, last error) is published at most every
  // PROGRESS_INTERVAL_MS; the results table is not rendered while it runs.
  // When BREAKER_THRESHOLD rows in a row fail, the workers wait at the gate
  // until the user chooses Continue or Stop.
  const runBatch = useCallback(async (
    inputs: Record<string, unknown>[],
    rowIndexOf: (slot: number) => number,
    concurrency: number,
    expectedOf?: (slot: number) => Record<string, unknown> | undefined
  ): Promise<{ results: (BatchResult | undefined)[]; runtime: number }> => {
    batchAbortRef.current = false;
    // One controller per batch. Stop does NOT abort it (in-flight rows are
    // allowed to land and be counted); only the unmount cleanup does.
    const controller = new AbortController();
    batchAbortControllerRef.current = controller;

    const total = inputs.length;
    const results: (BatchResult | undefined)[] = new Array(total);
    let next = 0;
    let done = 0;
    let succeeded = 0;
    let failed = 0;
    let retries = 0;
    let lastError: string | null = null;
    let lastProgressAt = 0;
    const startTime = performance.now();
    const meter = new ThroughputMeter();
    meter.restart(startTime, 0);
    const breaker = new CircuitBreaker();
    // Pending while the breaker holds the run
    let gate: Promise<void> | null = null;

    const publish = (force: boolean) => {
      const now = performance.now();
      if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
      lastProgressAt = now;
      meter.sample(now, done);
      setBatchProgress({
        current: done,
        total,
        succeeded,
        failed,
        retries,
        rate: meter.rate(),
        etaMs: meter.etaMs(total - done),
        lastError,
      });
    };

    const pause = (trip: BreakerTrip) => {
      if (gate) return;
      gate = new Promise<void>(resolve => {
        resumeBatchRef.current = (choice) => {
          resumeBatchRef.current = null;
          if (choice === 'stop') batchAbortRef.current = true;
          else breaker.acknowledge(trip);
          // Paused time is not scoring time
          meter.restart(performance.now(), done);
          gate = null;
          setBreakerTrip(null);
          resolve();
        };
      });
      setBreakerTrip(trip);
    };

    const worker = async (): Promise<void> => {
      for (;;) {
        while (gate) await gate;
        if (batchAbortRef.current || next >= total) return;
        const slot = next++;
        const result = await executeRow(rowIndexOf(slot), inputs[slot], controller.signal, () => {
          retries++;
        }, expectedOf?.(slot));
        // Cancelled: the panel is unmounting, so this worker stops rather
        // than recording a row nobody will see.
        if (!result) return;
        results[slot] = result;
        done++;
        if (result.error) {
          failed++;
          lastError = result.error;
        } else if (result.output) {
          succeeded++;
        }
        const trip = breaker.record(result.error);
        if (trip) pause(trip);
        publish(done === total || trip !== null);
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(Math.max(1, concurrency), total) }, () => worker())
      );
    } finally {
      // A gate left open by an unmount mid-pause must not hold anything
      resumeBatchRef.current = null;
      if (batchAbortControllerRef.current === controller) {
        batchAbortControllerRef.current = null;
      }
    }
    return { results, runtime: performance.now() - startTime };
  }, [executeRow]);

  // A fresh run of one mode. Its results replace that mode's last run.
  const handleBatchExecute = useCallback(async (
    mode: BatchMode,
    rows: Record<string, unknown>[],
    concurrency: number,
    expected?: Record<string, unknown>[] | null
  ) => {
    lastConcurrencyRef.current[mode] = concurrency;
    setRunningBatchMode(mode);
    setBatchPhase('run');
    setBreakerTrip(null);
    setBatchProgress(emptyProgress(rows.length));
    setBatchRuns(prev => ({ ...prev, [mode]: EMPTY_BATCH_RUN }));

    // Whatever happens below, the progress card must not outlive the run
    try {
      const { results, runtime } = await runBatch(
        rows,
        slot => slot,
        concurrency,
        expected ? slot => expected[slot] : undefined
      );
      // Each result sits at its own row index, so the filtered array is already
      // in rowIndex order (it may be partial if stopped early).
      const finished = results.filter((r): r is BatchResult => r !== undefined);
      setBatchRuns(prev => ({ ...prev, [mode]: { results: finished, stats: computeBatchStats(finished, runtime) } }));
    } finally {
      setRunningBatchMode(null);
      setBreakerTrip(null);
    }
  }, [runBatch]);

  const handleBatchExecuteFile = useCallback(
    (rows: Record<string, unknown>[], concurrency: number, expected?: Record<string, unknown>[] | null) =>
      handleBatchExecute('batch', rows, concurrency, expected),
    [handleBatchExecute]
  );
  const handleBatchExecuteCas = useCallback(
    (rows: Record<string, unknown>[], concurrency: number, expected?: Record<string, unknown>[] | null) =>
      handleBatchExecute('casTable', rows, concurrency, expected),
    [handleBatchExecute]
  );

  // Re-run only the failed rows of a mode's last run, from the inputs each
  // result kept, and put the new results in their places. Rows the retry does
  // not reach (Stop) keep their failure.
  const handleRetryFailed = useCallback(async (mode: BatchMode) => {
    if (runningBatchMode) return;
    const run = batchRuns[mode];
    const slots: number[] = [];
    run.results.forEach((r, i) => {
      if (r.error) slots.push(i);
    });
    if (slots.length === 0) return;

    setRunningBatchMode(mode);
    setBatchPhase('retry');
    setBreakerTrip(null);
    setBatchProgress(emptyProgress(slots.length));
    try {
      const { results, runtime } = await runBatch(
        slots.map(i => run.results[i].input),
        k => run.results[slots[k]].rowIndex,
        lastConcurrencyRef.current[mode],
        k => run.results[slots[k]].expected
      );
      setBatchRuns(prev => {
        // Cleared or replaced meanwhile: there is nothing to merge into
        if (prev[mode] !== run) return prev;
        const merged = run.results.slice();
        let attempted = 0;
        let recovered = 0;
        results.forEach((r, k) => {
          if (!r) return;
          attempted++;
          if (!r.error && r.output) recovered++;
          merged[slots[k]] = r;
        });
        const totalRuntime = (run.stats?.totalRuntime ?? 0) + runtime;
        return {
          ...prev,
          [mode]: {
            results: merged,
            stats: computeBatchStats(merged, totalRuntime),
            retry: { failed: slots.length, attempted, recovered },
          },
        };
      });
    } finally {
      setRunningBatchMode(null);
      setBreakerTrip(null);
    }
  }, [runningBatchMode, batchRuns, runBatch]);

  const handleRetryFailedFile = useCallback(() => handleRetryFailed('batch'), [handleRetryFailed]);
  const handleRetryFailedCas = useCallback(() => handleRetryFailed('casTable'), [handleRetryFailed]);

  const handleStopBatch = useCallback(() => {
    batchAbortRef.current = true;
    resumeBatchRef.current?.('stop');
  }, []);

  const handleContinueBatch = useCallback(() => {
    resumeBatchRef.current?.('continue');
  }, []);

  // Leaving the panel mid-batch (breadcrumb, "Select Different Step") must not
  // keep issuing scoring requests nobody will see: stop the worker loop AND
  // abort the requests already in flight (up to `concurrency`), and release a
  // run held by the circuit breaker. Stop only sets the flag, so a
  // user-requested stop still keeps the rows it already has.
  useEffect(() => {
    return () => {
      batchAbortRef.current = true;
      batchAbortControllerRef.current?.abort();
      batchAbortControllerRef.current = null;
      resumeBatchRef.current?.('stop');
    };
  }, []);

  // The batch mode on screen, and its last run (download, upload and Save as
  // Scenarios all act on the run the user is looking at)
  const activeBatchMode: BatchMode | null = executionMode === 'single' ? null : executionMode;
  const batchResults = activeBatchMode ? batchRuns[activeBatchMode].results : EMPTY_BATCH_RESULTS;

  // Clear the visible mode's batch results
  const handleClearBatchResults = useCallback(() => {
    if (!activeBatchMode) return;
    setBatchRuns(prev => ({ ...prev, [activeBatchMode]: EMPTY_BATCH_RUN }));
  }, [activeBatchMode]);

  // Switching modes keeps every mode's setup and results; clicking the active
  // tab does nothing.
  const handleModeChange = useCallback((mode: ExecutionMode) => {
    if (mode === executionMode) return;
    setExecutionMode(mode);
    setVisitedModes(prev => (prev.has(mode) ? prev : new Set(prev).add(mode)));
  }, [executionMode]);

  // Save selected batch rows as scenarios
  const handleSaveAsScenarios = useCallback((selectedIndices: number[]) => {
    retryDecisionSignature();
    setSelectedBatchIndices(selectedIndices);
    setShowBatchScenarios(true);
  }, [retryDecisionSignature]);

  // Load Test in the CAS tab: a decision's saved CAS-table tests
  const casTestSource = useMemo(
    () => (moduleType === 'Decision' && sourceURI
      ? { sourceURI, signature: decisionSignature, onOpen: retryDecisionSignature }
      : undefined),
    [moduleType, sourceURI, decisionSignature, retryDecisionSignature]
  );

  // Save CAS table setup as a test
  const handleSaveAsTest = useCallback((info: CasTableTestInfo) => {
    retryDecisionSignature();
    setCasTableTestInfo(info);
    setShowSaveTest(true);
  }, [retryDecisionSignature]);

  // Generate API call code examples
  const generateApiCode = useCallback((mode: 'single' | 'parallel') => {
    const baseUrl = getSasViyaUrl();
    const endpoint = `/microanalyticScore/modules/${module.id}/steps/${step.id}`;

    // Build sample input body
    const sampleInputs = (step.inputs ?? []).map(param => {
      let sampleValue: unknown;
      switch (param.type) {
        case 'decimal':
          sampleValue = 0.0;
          break;
        case 'integer':
        case 'bigint':
          sampleValue = 0;
          break;
        case 'string':
          sampleValue = '';
          break;
        case 'decimalArray':
        case 'integerArray':
        case 'bigintArray':
          sampleValue = param.dim ? Array(param.dim).fill(0) : [0];
          break;
        case 'stringArray':
          sampleValue = param.dim ? Array(param.dim).fill('') : [''];
          break;
        default:
          sampleValue = null;
      }
      return { name: param.name, value: sampleValue };
    });

    const requestBody = {
      inputs: sampleInputs,
      version: 1
    };

    // Build proc json write statements for each input (used by SAS single)
    const procJsonInputs = sampleInputs.map(input => {
      const lines: string[] = [];
      lines.push('            write open object;');
      lines.push(`                write values 'name' '${input.name}';`);
      if (typeof input.value === 'string') {
        lines.push(`                write values 'value' '${input.value}';`);
      } else if (Array.isArray(input.value)) {
        lines.push("                write values 'value';");
        lines.push('                write open array;');
        for (const v of input.value) {
          lines.push(`                    write values ${typeof v === 'string' ? `'${v}'` : v};`);
        }
        lines.push('                write close;');
      } else {
        lines.push(`                write values 'value' ${input.value};`);
      }
      lines.push('            write close;');
      return lines.join('\n');
    }).join('\n');

    // --- SINGLE MODE ---
    if (mode === 'single') {
      const pythonCode = `import requests

# API endpoint
url = "${baseUrl}${endpoint}"

# Request headers
headers = {
    "Authorization": "Bearer YOUR_ACCESS_TOKEN",
    "Content-Type": "application/vnd.sas.microanalytic.module.step.input+json",
    "Accept": "application/vnd.sas.microanalytic.module.step.output+json"
}

# Request body
payload = ${JSON.stringify(requestBody, null, 4).replace(/"/g, '"').split('\n').map((line, i) => i === 0 ? line : '    ' + line.trim()).join('\n')}

# Make the request
response = requests.post(url, json=payload, headers=headers)

# Parse response
if response.status_code == 200:
    result = response.json()
    print("Outputs:", result.get("outputs", []))
else:
    print(f"Error: {response.status_code}")
    print(response.text)`;

      const javascriptCode = `// API endpoint
const url = "${baseUrl}${endpoint}";

// Request body
const payload = ${JSON.stringify(requestBody, null, 2)};

// Make the request
fetch(url, {
  method: "POST",
  headers: {
    "Authorization": "Bearer YOUR_ACCESS_TOKEN",
    "Content-Type": "application/vnd.sas.microanalytic.module.step.input+json",
    "Accept": "application/vnd.sas.microanalytic.module.step.output+json"
  },
  body: JSON.stringify(payload)
})
  .then(response => {
    if (!response.ok) {
      throw new Error(\`HTTP error! status: \${response.status}\`);
    }
    return response.json();
  })
  .then(result => {
    console.log("Outputs:", result.outputs);
  })
  .catch(error => {
    console.error("Error:", error);
  });`;

      const sasCode = `* Get the Viya Host URL;
%let viyaHost=%sysfunc(getoption(SERVICESBASEURL));
* Module Name and Step endpoint;
%let moduleAndStepEndpoint = ${endpoint};

* Creating the row to be scored;
filename modIn temp;

proc json out=modIn pretty;
    write open object;
        write values 'inputs';
        write open array;
${procJsonInputs}
        write close;
    write close;
quit;

* Capture the output;
filename modOut temp;

* https://developer.sas.com/rest-apis/microanalyticScore/createStepExecution;
proc http url = "&viyaHost.&moduleAndStepEndpoint."
    method = 'Post'
    in = modIn
    out = modOut
    ct = 'application/json'
    oauth_bearer = sas_services;
    headers 'Accept'='application/json';
run;

%if &SYS_PROCHTTP_STATUS_CODE. NE 201 %then %do;
    %put ERROR: The row could not be scored. The API responded with &SYS_PROCHTTP_STATUS_CODE.: &SYS_PROCHTTP_STATUS_PHRASE.;
%end;

libname modOut json;

title "Output from scoring &moduleAndStepEndpoint.";
proc print data=modOut.outputs(drop=ordinal_root ordinal_outputs);
quit;
title;`;

      return { pythonCode, javascriptCode, sasCode };
    }

    // --- Helper: Build input names/types for parallel ---
    const inputParamNames = (step.inputs ?? []).map(p => p.name);
    const numericInputs = new Set(
      (step.inputs ?? [])
        .filter(p => ['decimal', 'integer', 'bigint'].includes(p.type))
        .map(p => p.name)
    );

    // --- PARALLEL MODE ---
    const pythonCode = `import requests
import csv
from concurrent.futures import ThreadPoolExecutor, as_completed

# API endpoint
url = "${baseUrl}${endpoint}"

# Request headers
headers = {
    "Authorization": "Bearer YOUR_ACCESS_TOKEN",
    "Content-Type": "application/vnd.sas.microanalytic.module.step.input+json",
    "Accept": "application/vnd.sas.microanalytic.module.step.output+json"
}

# Number of parallel threads
n_threads = 4

# Read input data from CSV
# Expected columns: ${inputParamNames.join(', ')}
input_rows = []
with open("input_data.csv", "r") as f:
    reader = csv.DictReader(f)
    for row in reader:
        input_rows.append(row)

print(f"Scoring {len(input_rows)} rows with {n_threads} parallel threads...")

def score_row(index, row):
    """Score a single row and return the result."""
    payload = {
        "inputs": [${sampleInputs.map(inp => {
          const isNumeric = numericInputs.has(inp.name);
          return `{"name": "${inp.name}", "value": ${isNumeric ? `float(row["${inp.name}"])` : `row["${inp.name}"]`}}`;
        }).join(',\n                   ')}],
        "version": 1
    }

    response = requests.post(url, json=payload, headers=headers)

    if response.status_code == 200:
        result = response.json()
        outputs = {o["name"]: o["value"] for o in result.get("outputs", [])}
        return {"row": index + 1, "status": "success", **outputs}
    else:
        return {"row": index + 1, "status": "error", "error": response.text}

# Execute in parallel using ThreadPoolExecutor
results = [None] * len(input_rows)
completed = 0

with ThreadPoolExecutor(max_workers=n_threads) as executor:
    futures = {
        executor.submit(score_row, i, row): i
        for i, row in enumerate(input_rows)
    }

    for future in as_completed(futures):
        idx = futures[future]
        results[idx] = future.result()
        completed += 1
        if completed % 10 == 0:
            print(f"  Completed {completed}/{len(input_rows)}")

results = [r for r in results if r is not None]
print(f"Done. {sum(1 for r in results if r['status'] == 'success')}/{len(results)} succeeded.")

# Write results to CSV
if results:
    with open("output_results.csv", "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=results[0].keys())
        writer.writeheader()
        writer.writerows(results)
    print("Results saved to output_results.csv")`;

    const javascriptCode = `import { readFileSync, writeFileSync } from "fs";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";

// API endpoint
const url = "${baseUrl}${endpoint}";

// Request headers
const headers = {
  "Authorization": "Bearer YOUR_ACCESS_TOKEN",
  "Content-Type": "application/vnd.sas.microanalytic.module.step.input+json",
  "Accept": "application/vnd.sas.microanalytic.module.step.output+json"
};

// Number of parallel requests
const nThreads = 4;

// Read input data from CSV
// Expected columns: ${inputParamNames.join(', ')}
const csvContent = readFileSync("input_data.csv", "utf-8");
const inputRows = parse(csvContent, { columns: true, skip_empty_lines: true });

console.log(\`Scoring \${inputRows.length} rows with \${nThreads} parallel workers...\`);

async function scoreRow(index, row) {
  const payload = {
    inputs: [${sampleInputs.map(inp => {
      const isNumeric = numericInputs.has(inp.name);
      return `{ name: "${inp.name}", value: ${isNumeric ? `Number(row["${inp.name}"])` : `row["${inp.name}"]`} }`;
    }).join(',\n              ')}],
    version: 1
  };

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  if (response.ok) {
    const result = await response.json();
    const outputs = Object.fromEntries(result.outputs.map(o => [o.name, o.value]));
    return { row: index + 1, status: "success", ...outputs };
  } else {
    return { row: index + 1, status: "error", error: await response.text() };
  }
}

// Parallel execution with concurrency limit
const results = new Array(inputRows.length);
let nextIndex = 0;
let completed = 0;

async function worker() {
  while (nextIndex < inputRows.length) {
    const i = nextIndex++;
    results[i] = await scoreRow(i, inputRows[i]);
    completed++;
    if (completed % 10 === 0) console.log(\`  Completed \${completed}/\${inputRows.length}\`);
  }
}

await Promise.all(Array.from({ length: Math.min(nThreads, inputRows.length) }, () => worker()));

console.log(\`Done. \${results.filter(r => r.status === "success").length}/\${results.length} succeeded.\`);

// Write results to CSV
writeFileSync("output_results.csv", stringify(results, { header: true }));
console.log("Results saved to output_results.csv");`;

    // SAS parallel: proc ds2 with threads and HTTP package

    // Build DS2 input column declarations
    const ds2InputDecls = (step.inputs ?? []).map(p => {
      const isNumeric = ['decimal', 'integer', 'bigint'].includes(p.type);
      return isNumeric ? `        dcl double ${p.name};` : `        dcl varchar(200) ${p.name};`;
    }).join('\n');

    // Build DS2 output column declarations from step outputs
    const ds2OutputDecls = (step.outputs ?? []).map(p => {
      const isNumeric = ['decimal', 'integer', 'bigint'].includes(p.type);
      return isNumeric ? `        dcl double out_${p.name};` : `        dcl varchar(2000) out_${p.name};`;
    }).join('\n');

    // Build sample data step lines for creating input data
    const sampleDataLines = (step.inputs ?? []).map(p => {
      const isNumeric = ['decimal', 'integer', 'bigint'].includes(p.type);
      if (isNumeric) {
        return `        ${p.name} = i;`;
      }
      return `        ${p.name} = cats('value_', i);`;
    }).join('\n');

    // Build input value assignments in thread (vary by row index i)
    const threadInputAssignments = (step.inputs ?? []).map(p => {
      const isNumeric = ['decimal', 'integer', 'bigint'].includes(p.type);
      if (isNumeric) {
        return `                ${p.name} = i;`;
      }
      return `                ${p.name} = cats('value_', i);`;
    }).join('\n');

    // Build JSON payload construction using cats()
    const jsonBuildLines = (step.inputs ?? []).map((p, idx) => {
      const isNumeric = ['decimal', 'integer', 'bigint'].includes(p.type);
      const comma = idx > 0 ? ',' : '';
      if (isNumeric) {
        return `                jsonPayload = cats(jsonPayload, '${comma}{"name":"${p.name}","value":', strip(put(${p.name}, best32.)), '}');`;
      }
      return `                jsonPayload = cats(jsonPayload, '${comma}{"name":"${p.name}","value":"', strip(${p.name}), '"}');`;
    }).join('\n');

    // Build JSON response parsing for output variables (use upcase for case-insensitive match)
    const ds2OutputParsing = (step.outputs ?? []).map((p, idx) => {
      const isNumeric = ['decimal', 'integer', 'bigint'].includes(p.type);
      const prefix = idx === 0 ? 'if' : 'else if';
      if (isNumeric) {
        return `                                    ${prefix} upcase(inName) = '${p.name.toUpperCase()}' then out_${p.name} = inputn(strip(token), 'best.');`;
      }
      return `                                    ${prefix} upcase(inName) = '${p.name.toUpperCase()}' then out_${p.name} = strip(token);`;
    }).join('\n');

    const sasCode = `* Macro variable containing the Viya Host name;
%let viyaHost = %sysfunc(getoption(SERVICESBASEURL));
* Module Name and Step endpoint;
%let moduleAndStepEndpoint = ${endpoint};
* Full scoring URL (resolved here so DS2 can use it as a string literal);
%let scoringUrl = &viyaHost.&moduleAndStepEndpoint.;

* Number of parallel threads;
%let n_threads = 4;

/*------------------------------------------------------------*/
/* Sample input data - replace with your own dataset          */
/*------------------------------------------------------------*/
data work.input_data;
    do i = 1 to 20;
${sampleDataLines}
        output;
    end;
    drop i;
run;

/* Count rows for the thread loop */
data _null_;
    set work.input_data nobs=n;
    call symputx('n_rows', n);
    stop;
run;

/*------------------------------------------------------------*/
/* Proc DS2: Parallel HTTP POST requests in Compute           */
/*                                                            */
/* NOTE: DS2 threads cannot read SAS work tables directly     */
/* when using nolibs + BASE driver. Instead, threads self-    */
/* assign rows via round-robin and compute input values.      */
/* Modify the input assignments below for your use case.      */
/*------------------------------------------------------------*/
proc ds2 nolibs
    conn="(driver=base; catalog=work;
           schema=(name=work; primarypath={%sysfunc(pathname(work))}))";

    /*--------------------------------------------------------*/
    /* THREAD: Each of the &n_threads threads self-assigns     */
    /* rows using round-robin on _threadid_.                   */
    /*--------------------------------------------------------*/
    thread work.score_thread / overwrite=yes;

        /* Input columns (echoed to output for traceability) */
${ds2InputDecls}

        /* Output columns */
${ds2OutputDecls}
        dcl double http_status;
        dcl double thread_id;
        dcl double row_id;

        /* Package declarations */
        dcl package http h();
        dcl package json j();

        /* Temp variables */
        dcl varchar(65000) response;
        dcl varchar(65000) jsonPayload;
        dcl int rc prc tokenType parseFlags;
        dcl nvarchar(32000) token;
        dcl varchar(512) url;
        dcl varchar(256) inName;
        dcl int i isInOutputs;

        drop response jsonPayload rc prc tokenType parseFlags token url inName i isInOutputs;

        method run();

            thread_id = _threadid_;
            url = %str(%')&scoringUrl.%str(%');

            /* Round-robin: this thread takes every &n_threads-th row */
            do i = _threadid_ to &n_rows by &n_threads;

                row_id = i;

                /*----------------------------------------------------*/
                /* Set input values for this row.                      */
                /* Replace these with your own per-row logic.          */
                /*----------------------------------------------------*/
${threadInputAssignments}

                /* Build JSON payload dynamically from input values */
                jsonPayload = '{"inputs":[';
${jsonBuildLines}
                jsonPayload = cats(jsonPayload, '],"version":1}');

                /* Make the POST request */
                h.createPostMethod(url);
                h.setRequestContentType('application/json');
                h.addSASoAuthToken();
                h.setRequestBodyAsString(jsonPayload);
                h.executeMethod();
                http_status = h.getStatusCode();
                h.getResponseBodyAsString(response, rc);

                if rc ne 0 then do;
                    put 'ERROR: getResponseBodyAsString failed for row ' i ' rc=' rc;
                end;
                else do;
                    /* Parse the JSON response to extract outputs */
                    prc = j.createParser(response);
                    if prc ne 0 then
                        put 'ERROR: createParser failed for row ' i ' prc=' prc;
                    else do;
                        isInOutputs = 0;
                        inName = '';
                        rc = 0;

                        do while (rc = 0);
                            j.getNextToken(rc, token, tokenType, parseFlags);
                            if rc ne 0 then leave;

                            if token = 'outputs' then isInOutputs = 1;

                            if isInOutputs then do;
                                if token = 'name' then do;
                                    j.getNextToken(rc, token, tokenType, parseFlags);
                                    if rc = 0 then inName = strip(token);
                                end;
                                else if token = 'value' then do;
                                    j.getNextToken(rc, token, tokenType, parseFlags);
                                    if rc = 0 then do;
${ds2OutputParsing || '                                        /* No output variables defined */'}
                                    end;
                                end;
                            end;
                        end;

                        j.destroyParser();
                    end;
                end;

                output;

            end; /* do i */

        end; /* method run */

    endthread;
    run;

    /*--------------------------------------------------------*/
    /* DATA: Launch threads and collect all results.           */
    /*--------------------------------------------------------*/
    data work.scored_results (overwrite=yes);

${ds2InputDecls}
${ds2OutputDecls}
        dcl double http_status;
        dcl double thread_id;
        dcl double row_id;

        dcl thread work.score_thread t;

        method run();
            set from t threads=&n_threads;
            output;
        end;

    enddata;
    run;

quit;

/* Sort and display results */
proc sort data=work.scored_results;
    by row_id;
run;

title "Parallel Scoring Results for &moduleAndStepEndpoint. (&n_threads threads)";
proc print data=work.scored_results noobs;
quit;
title;`;

    return { pythonCode, javascriptCode, sasCode };
  }, [module.id, step.id, step.inputs, step.outputs]);

  // Built once per mode while the card is open, not on every keystroke in the
  // input form (ScorePanel re-renders per character while it is mounted).
  const apiCode = useMemo(
    () => (showApiCall ? generateApiCode(apiCodeMode) : null),
    [showApiCall, apiCodeMode, generateApiCode]
  );
  const apiCodeText = apiCodeLanguage === 'python'
    ? apiCode?.pythonCode
    : apiCodeLanguage === 'sas'
    ? apiCode?.sasCode
    : apiCode?.javascriptCode;

  // Build CSV string from batch results
  const buildResultsCsv = useCallback(() => {
    if (batchResults.length === 0) return '';

    const outputParams = batchResults.find(r => r.output)?.output?.outputs?.map(o => o.name) ?? [];
    const inputParams = Object.keys(batchResults[0]?.input ?? {});
    // Outputs compared with an expected column: Expected_<o> and Match_<o>
    // follow the outputs, so a downloaded file can be uploaded again as a
    // regression suite (Expected_ columns are suggested as expectations).
    const expectedParams: string[] = [];
    {
      const seen = new Set<string>();
      for (const r of batchResults) {
        if (!r.expected) continue;
        for (const name of Object.keys(r.expected)) {
          if (!seen.has(name)) {
            seen.add(name);
            expectedParams.push(name);
          }
        }
      }
    }
    const hasExpected = expectedParams.length > 0;

    const headers = [
      'Row', 'Status',
      ...inputParams.map(p => `Input_${p}`),
      ...outputParams.map(p => `Output_${p}`),
      ...expectedParams.map(p => `Expected_${p}`),
      ...expectedParams.map(p => `Match_${p}`),
      ...(hasExpected ? ['Check'] : []),
      'Runtime_ms', 'Error', 'Source_Link', 'Version',
    ];

    // Serialize datagrids and other structured values as JSON, not "[object Object]"
    const toCsvValue = (value: unknown): string => {
      if (value === null || value === undefined) return '';
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    };

    const csvRows = batchResults.map(result => {
      const row: string[] = [
        String(result.rowIndex + 1),
        result.error ? 'Failed' : (result.output?.executionState ?? 'Unknown'),
      ];

      inputParams.forEach(param => {
        row.push(toCsvValue(result.input[param]));
      });

      const outputByName = new Map(result.output?.outputs?.map(o => [o.name, o.value]) ?? []);
      outputParams.forEach(param => {
        row.push(toCsvValue(outputByName.get(param)));
      });

      if (hasExpected) {
        expectedParams.forEach(param => {
          row.push(formatCheckValue(result.expected?.[param]));
        });
        // match / differs; blank when the cell was blank or the row failed
        expectedParams.forEach(param => {
          const check = result.check;
          if (!check || !check.checked.includes(param)) row.push('');
          else row.push(check.failed.includes(param) ? 'differs' : 'match');
        });
        row.push(!result.check ? '' : result.check.status === 'fail' ? 'differs' : result.check.status === 'pass' ? 'match' : 'not checked');
      }

      row.push(String(result.executionTime));
      row.push(result.error ?? '');
      row.push(sourceLink ?? '');
      row.push(moduleVersion);
      return row;
    });

    return [
      headers.join(','),
      ...csvRows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')),
    ].join('\n');
  }, [batchResults, sourceLink, moduleVersion]);

  // The multi-megabyte CSV for a large batch is built when the upload dialog
  // opens, not on every render while it is open; it is released on close.
  const uploadCsv = useMemo(
    () => (showCasUpload ? buildResultsCsv() : ''),
    [showCasUpload, buildResultsCsv]
  );

  // Download batch results as CSV
  const handleDownloadResults = useCallback(() => {
    const csvContent = buildResultsCsv();
    if (!csvContent) return;

    saveTextFile(csvContent, `${module.name}_${step.id}_results.csv`, 'text/csv;charset=utf-8;');
  }, [buildResultsCsv, module.name, step.id]);

  return (
    <div className="score-panel">
      <PageHeader
        title={`Execute: ${step.id}`}
        breadcrumbs={[
          { label: 'All Modules', onClick: onBack },
          { label: module.name, onClick: onSelectAnotherStep },
          { label: step.id },
        ]}
        actions={
          <div className="score-panel__header-actions">
            <Button
              variant="secondary"
              onClick={handleToggleSource}
              loading={loadingSource}
            >
              {showSource ? 'Hide Source' : 'View Source'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => setShowApiCall(!showApiCall)}
            >
              {showApiCall ? 'Hide API Call' : 'View API Call'}
            </Button>
            <Button variant="secondary" onClick={onSelectAnotherStep}>
              Select Step
            </Button>
          </div>
        }
      />

      {/* Source Code Section */}
      {showSource && (
        <Card className="score-panel__source-card">
          <CardHeader
            actions={
              <Button variant="tertiary" size="small" onClick={() => setShowSource(false)}>
                Close
              </Button>
            }
          >
            <h2>Module Source Code</h2>
          </CardHeader>
          <CardBody>
            {loadingSource ? (
              <Loading message="Loading source code..." />
            ) : sourceError ? (
              <Alert variant="error" title="Error loading source">
                {sourceError}
              </Alert>
            ) : sourceData ? (
              <pre className="score-panel__source-code">
                <code>{sourceData.source}</code>
              </pre>
            ) : null}
          </CardBody>
        </Card>
      )}

      {/* API Call Code Section */}
      {showApiCall && (
        <Card className="score-panel__api-card">
          <CardHeader
            actions={
              <div className="score-panel__api-actions">
                <div className="score-panel__language-toggle" role="group" aria-label="Language">
                  <Button
                    variant={apiCodeLanguage === 'python' ? 'primary' : 'tertiary'}
                    size="small"
                    aria-pressed={apiCodeLanguage === 'python'}
                    onClick={() => setApiCodeLanguage('python')}
                  >
                    Python
                  </Button>
                  <Button
                    variant={apiCodeLanguage === 'javascript' ? 'primary' : 'tertiary'}
                    size="small"
                    aria-pressed={apiCodeLanguage === 'javascript'}
                    onClick={() => setApiCodeLanguage('javascript')}
                  >
                    JavaScript
                  </Button>
                  <Button
                    variant={apiCodeLanguage === 'sas' ? 'primary' : 'tertiary'}
                    size="small"
                    aria-pressed={apiCodeLanguage === 'sas'}
                    onClick={() => setApiCodeLanguage('sas')}
                  >
                    SAS
                  </Button>
                </div>
                <Button
                  variant="tertiary"
                  size="small"
                  onClick={() => {
                    if (apiCodeText) navigator.clipboard.writeText(apiCodeText);
                  }}
                >
                  Copy Code
                </Button>
                <Button variant="tertiary" size="small" onClick={() => setShowApiCall(false)}>
                  Close
                </Button>
              </div>
            }
          >
            <h2>API Call Example</h2>
          </CardHeader>
          <CardBody>
            <div className="score-panel__api-mode-toggle" role="group" aria-label="Rows">
              <Button
                variant={apiCodeMode === 'single' ? 'primary' : 'tertiary'}
                size="small"
                aria-pressed={apiCodeMode === 'single'}
                onClick={() => setApiCodeMode('single')}
              >
                Single Row
              </Button>
              <Button
                variant={apiCodeMode === 'parallel' ? 'primary' : 'tertiary'}
                size="small"
                aria-pressed={apiCodeMode === 'parallel'}
                onClick={() => setApiCodeMode('parallel')}
              >
                Parallel
              </Button>
            </div>
            <pre className="score-panel__source-code">
              <code>{apiCodeText ?? ''}</code>
            </pre>
          </CardBody>
        </Card>
      )}

      {/* Mode tabs (WAI-ARIA tabs: arrow keys, Home and End move between them) */}
      <div
        className="score-panel__tabs"
        role="tablist"
        aria-label="Execution mode"
        onKeyDown={(e) => {
          const i = EXECUTION_MODES.findIndex(m => m.mode === executionMode);
          let next: number;
          if (e.key === 'ArrowRight') next = (i + 1) % EXECUTION_MODES.length;
          else if (e.key === 'ArrowLeft') next = (i - 1 + EXECUTION_MODES.length) % EXECUTION_MODES.length;
          else if (e.key === 'Home') next = 0;
          else if (e.key === 'End') next = EXECUTION_MODES.length - 1;
          else return;
          e.preventDefault();
          handleModeChange(EXECUTION_MODES[next].mode);
          document.getElementById(`score-tab-${EXECUTION_MODES[next].mode}`)?.focus();
        }}
      >
        {EXECUTION_MODES.map(({ mode, label }) => (
          <button
            key={mode}
            id={`score-tab-${mode}`}
            type="button"
            role="tab"
            aria-selected={executionMode === mode}
            aria-controls={`score-panel-${mode}`}
            tabIndex={executionMode === mode ? 0 : -1}
            className={`score-panel__tab${executionMode === mode ? ' score-panel__tab--on' : ''}`}
            onClick={() => handleModeChange(mode)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Outside the mode panels, so a run that ends while another mode is shown is still announced */}
      <span className="sr-only" role="status">{runNote}</span>

      <div className="score-panel__content">
        {/* Single Execution Mode. Every mode stays mounted once opened and is
            hidden while another is shown, so nothing is lost by switching. */}
        <div className="score-panel__mode-body" id="score-panel-single" role="tabpanel" aria-labelledby="score-tab-single" hidden={executionMode !== 'single'}>
          <Card className="score-panel__input-card">
            <CardHeader
              actions={
                <div className="score-panel__input-actions">
                  {moduleType === 'Decision' && sourceURI && (
                    <Button
                      variant="tertiary"
                      size="small"
                      onClick={() => {
                        retryDecisionSignature();
                        setShowLoadScenario(true);
                      }}
                    >
                      Load Scenario
                    </Button>
                  )}
                  <Button variant="tertiary" size="small" onClick={handleAutoFill}>
                    Auto-fill Defaults
                  </Button>
                  <Button variant="tertiary" size="small" onClick={handleReset}>
                    Clear All
                  </Button>
                </div>
              }
            >
              <h2>Input Parameters ({formParameters.length})</h2>
            </CardHeader>
            <CardBody>
              {(draftRestored || inputNotice) && (
                <div className="score-panel__input-notice" role="status" aria-live="polite">
                  <span>
                    {inputNotice ?? 'Restored the inputs you entered for this step earlier in this browser tab.'}
                  </span>
                  <Button
                    variant="tertiary"
                    size="small"
                    onClick={() => {
                      setInputNotice(null);
                      dismissDraftRestored();
                    }}
                    aria-label="Dismiss this note"
                  >
                    Dismiss
                  </Button>
                </div>
              )}
              <InputForm
                parameters={formParameters}
                values={inputValues}
                onChange={setInputValues}
                disabled={executing}
                datagridParams={datagridParams}
              />
            </CardBody>
            <CardFooter>
              <Button
                variant="primary"
                size="large"
                onClick={handleExecute}
                loading={executing}
              >
                {executing ? 'Executing...' : 'Execute Score'}
              </Button>
            </CardFooter>
          </Card>

          {/* Error Display */}
          {error && (
            <Alert variant="error" title="Execution Error" dismissible onClose={reset}>
              {error}
              {output && ' The results below are from the previous successful run.'}
            </Alert>
          )}

          {/* Output Display */}
          {output && (
            <div className="score-panel__output-section">
              <div className="score-panel__output-header">
                <h2>{outputStale ? 'Results (previous run)' : 'Results'}</h2>
                <div className="score-panel__output-actions">
                  {moduleType === 'Decision' && output?.executionState === 'completed' && sourceURI && (
                    <Button
                      variant="secondary"
                      size="small"
                      disabled={outputStale || !outputInputValues}
                      aria-describedby={outputStale ? 'score-panel-stale-note' : undefined}
                      onClick={() => {
                        retryDecisionSignature();
                        setShowSaveScenario(true);
                      }}
                    >
                      Save as Scenario
                    </Button>
                  )}
                  <Button variant="tertiary" size="small" onClick={handleClearOutputs}>
                    Clear Results
                  </Button>
                </div>
              </div>
              {inputsChangedSinceRun && (
                <Alert
                  variant="warning"
                  title="Inputs changed since this run"
                  actions={
                    <Button variant="secondary" size="small" onClick={handleExecute} disabled={executing}>
                      Run again
                    </Button>
                  }
                >
                  <span id="score-panel-stale-note">
                    These results were produced by the inputs as they were at the last run. Run again
                    to score the current inputs; Save as Scenario is available again after the run.
                  </span>
                </Alert>
              )}
              {!inputsChangedSinceRun && lastRunFailed && (
                <p className="score-panel__stale-note" id="score-panel-stale-note">
                  The last run failed. These are the results of the previous successful run;
                  run again to save a scenario.
                </p>
              )}
              <div className={outputStale ? 'score-panel__output--stale' : undefined}>
                <OutputDisplay
                  output={output}
                  parameters={outputParameters}
                  executionTime={executionTime}
                  expected={scenarioMatchesOutput ? loadedScenario?.expected : null}
                  expectedSource={loadedScenario?.name}
                  hideOutput={hideTraceOutput}
                />
              </div>
              <div className={outputStale ? 'score-panel__output--stale' : undefined}>
                <TracePanel
                  outputs={output.outputs ?? []}
                  sourceURI={sourceURI}
                  onPlay={decisionIdOfSource && !outputStale && !hereRun ? handlePlayTrace : undefined}
                  onStepSelect={hereRun ? (nodeId) => setStepRequest(prev => ({ nodeId, seq: (prev?.seq ?? 0) + 1 })) : undefined}
                />
                {hereRun && (
                  <Suspense fallback={<Loading size="small" message="Loading the diagram…" />}>
                    <TraceWorkbench
                      sourceURI={hereRun.sourceURI}
                      run={hereRun}
                      stepRequest={stepRequest}
                      onOpenFlowPage={outputStale ? undefined : () => handlePlayTrace(hereRun.outputs)}
                    />
                  </Suspense>
                )}
              </div>
              {loadedScenario && !scenarioMatchesOutput && (
                <p className="score-panel__stale-note">
                  The expected values of scenario &ldquo;{loadedScenario.name}&rdquo; apply to its own
                  inputs, so they are not shown for this run. Load the scenario again to check it.
                </p>
              )}
            </div>
          )}

          <RunHistory
            runs={runHistory}
            inputParameters={step.inputs ?? []}
            outputParameters={outputParameters}
            onRestore={handleRestoreRun}
            onClear={clearRunHistory}
            disabled={executing}
          />
        </div>

        {/* Batch Execution Mode */}
        {visitedModes.has('batch') && (
          <div className="score-panel__mode-body" id="score-panel-batch" role="tabpanel" aria-labelledby="score-tab-batch" hidden={executionMode !== 'batch'}>
            <FileUpload
              parameters={formParameters}
              outputParameters={outputParameters}
              onExecuteBatch={handleBatchExecuteFile}
              executing={batchExecuting}
            />

            {/* Batch Progress */}
            {runningBatchMode === 'batch' && (
              <BatchProgressCard
                progress={batchProgress}
                phase={batchPhase}
                trip={breakerTrip}
                onStop={handleStopBatch}
                onContinue={handleContinueBatch}
              />
            )}

            {/* Batch Results */}
            {batchRuns.batch.results.length > 0 && runningBatchMode !== 'batch' && (
              <BatchResults
                results={batchRuns.batch.results}
                trace={fileTrace}
                renderPaths={renderFilePaths}
                renderSankey={renderFileSankey}
                parameters={outputParameters}
                stats={batchRuns.batch.stats}
                retryOutcome={batchRuns.batch.retry}
                onRetryFailed={handleRetryFailedFile}
                retryDisabled={batchExecuting}
                onClear={handleClearBatchResults}
                onDownload={handleDownloadResults}
                onUploadToCas={openCasUpload}
                onSaveRecords={decisionIdOfSource ? saveFileRecords : undefined}
                onSaveAsScenarios={moduleType === 'Decision' && sourceURI ? handleSaveAsScenarios : undefined}
              />
            )}

          </div>
        )}

        {/* CAS Table Execution Mode */}
        {visitedModes.has('casTable') && (
          <div className="score-panel__mode-body" id="score-panel-casTable" role="tabpanel" aria-labelledby="score-tab-casTable" hidden={executionMode !== 'casTable'}>
            <CasTableScore
              parameters={formParameters}
              outputParameters={outputParameters}
              onExecuteBatch={handleBatchExecuteCas}
              executing={batchExecuting}
              onSaveAsTest={moduleType === 'Decision' && sourceURI ? handleSaveAsTest : undefined}
              testSource={casTestSource}
            />

            {/* Batch Progress */}
            {runningBatchMode === 'casTable' && (
              <BatchProgressCard
                progress={batchProgress}
                phase={batchPhase}
                trip={breakerTrip}
                onStop={handleStopBatch}
                onContinue={handleContinueBatch}
              />
            )}

            {/* Batch Results */}
            {batchRuns.casTable.results.length > 0 && runningBatchMode !== 'casTable' && (
              <BatchResults
                results={batchRuns.casTable.results}
                trace={casTrace}
                renderPaths={renderCasPaths}
                renderSankey={renderCasSankey}
                parameters={outputParameters}
                stats={batchRuns.casTable.stats}
                retryOutcome={batchRuns.casTable.retry}
                onRetryFailed={handleRetryFailedCas}
                retryDisabled={batchExecuting}
                onClear={handleClearBatchResults}
                onDownload={handleDownloadResults}
                onUploadToCas={openCasUpload}
                onSaveRecords={decisionIdOfSource ? saveCasRecords : undefined}
                onSaveAsScenarios={moduleType === 'Decision' && sourceURI ? handleSaveAsScenarios : undefined}
              />
            )}

          </div>
        )}
      </div>

      {/* CAS Upload Dialog */}
      {showCasUpload && (
        <CasUploadDialog
          csvContent={uploadCsv}
          rowCount={batchResults.length}
          defaultTableName={`${module.name}_${step.id}_results`.replace(/[^a-zA-Z0-9_]/g, '_')}
          onClose={() => setShowCasUpload(false)}
        />
      )}

      {saveRecordsMode && sourceURI && (
        <SaveRecordsDialog
          records={batchRuns[saveRecordsMode].results.map(r => ({
            row: r.rowIndex + 1,
            inputs: r.input,
            outputs: r.output?.outputs ?? null,
            error: r.error,
            expected: r.expected,
            runtimeMs: r.executionTime,
          }))}
          sourceURI={sourceURI}
          moduleName={module.name}
          inputs={step.inputs ?? []}
          outputs={step.outputs ?? []}
          onClose={() => setSaveRecordsMode(null)}
        />
      )}

      {showLoadScenario && sourceURI && (
        <LoadScenarioDialog
          sourceURI={sourceURI}
          moduleId={module.id}
          step={step}
          signature={decisionSignature}
          onLoad={handleLoadScenario}
          onShowFlow={decisionIdOfSource ? (records, source) => openBatchFlow(records, `the runs of ${source}`) : undefined}
          onClose={() => setShowLoadScenario(false)}
        />
      )}

      {showSaveScenario && sourceURI && output && outputInputValues && (
        <SaveScenarioDialog
          module={module}
          sourceURI={sourceURI}
          inputValues={outputInputValues}
          inputParameters={step.inputs ?? []}
          outputValues={output.outputs}
          outputParameters={outputParameters}
          decisionSignature={decisionSignature}
          onClose={() => setShowSaveScenario(false)}
        />
      )}

      {showBatchScenarios && sourceURI && (
        <SaveBatchScenariosDialog
          module={module}
          sourceURI={sourceURI}
          rows={selectedBatchIndices
            .map(i => batchResults[i])
            .filter(r => r?.output != null)
            .map(r => ({ input: r.input, output: r.output! }))}
          inputParameters={step.inputs ?? []}
          outputParameters={outputParameters}
          decisionSignature={decisionSignature}
          onClose={() => setShowBatchScenarios(false)}
        />
      )}

      {showSaveTest && sourceURI && casTableTestInfo && (
        <SaveTestDialog
          module={module}
          sourceURI={sourceURI}
          casTableInfo={casTableTestInfo}
          inputParameters={step.inputs ?? []}
          decisionSignature={decisionSignature}
          onClose={() => setShowSaveTest(false)}
        />
      )}
    </div>
  );
};

export default ScorePanel;
