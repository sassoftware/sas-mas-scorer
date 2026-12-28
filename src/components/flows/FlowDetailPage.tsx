// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { decisionCacheKey, decisionUri, getDecision, getDecisionRevision } from '../../api/decisions';
import {
  getRestApiDefinitionByUri, restApiDefinitionCacheKey, REST_API_DEFINITION_TYPE, type RestApiDefinitionDetail,
} from '../../api/restApiDefinitions';
import { getRuleSetBundle, ruleSetBundleCacheKey, type RuleSetBundle } from '../../api/rulesets';
import { findTraceValue, parseTrace } from '../../utils/trace/contract';
import { isMarkerNode, type FlowGraph } from '../../utils/trace/replay';
import { readTraceBatch, readTraceRun, type TraceRun } from '../../utils/trace/playerStore';
import { aggregateTraces } from '../../utils/trace/aggregate';
import TracePlayer from '../trace/TracePlayer';
import TracePopulation, { type RecordSelection } from '../trace/TracePopulation';
import RecordsDialog from '../trace/RecordsDialog';
import TraceGeneratorDialog from '../trace/TraceGeneratorDialog';
import TraceScenarioSave from '../trace/TraceScenarioSave';
import RuleSetPanel, { type RuleSetVisit } from '../trace/RuleSetPanel';
import { useCoverageRuleSets, useTracePlayback } from '../trace/useTraceViews';
import { subscribeRequestCache } from '../../api/requestCache';
import { collectCustomObjectUris, collectRuleSetIds, collectSubDecisionUris, extractSteps } from '../../utils/classify';
import { ViyaApiError } from '../../utils/apiErrors';
import type { DecisionFlow, SidNodeData, Step } from '../../types/sid';
import {
  buildVariableUsageIndex, graphUsageNodes, traceRoles, variableKey, type TraceRole,
} from '../../flow/variableUsage';
import { Alert, Button, CopyFailureDetails, Loading } from '../common';
import FlowHeader from './FlowHeader';
import FlowDiagram, { type DiagramGraph, type DiagramPopulation, type DiagramReplay, type FocusRequest, type SelectVia } from './FlowDiagram';
import FlowSidePanel from './FlowSidePanel';
import FlowCodeModal from './FlowCodeModal';
import WorkflowHistoryModal from './WorkflowHistoryModal';
import { finderEntries } from './FlowNodeFinder';
import { TraceSummaryBar, type TraceInfo, type TraceListItem } from './VariableTrace';

interface FlowDetailPageProps {
  flowId: string;
}

/** Nesting levels of sub-decisions to fetch; the diagram expands the same depth. */
const MAX_SUB_DECISION_DEPTH = 3;

const BACK_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
  </svg>
);

/** A referenced object the page could not load. */
interface LoadFailure {
  /** Sub-decision URI, rule set id or REST API definition URI. */
  ref: string;
  kind: 'Sub-decision' | 'Rule set' | 'REST API definition';
  name: string;
  message: string;
}

function failureMessage(reason: unknown): string {
  if (reason instanceof ViyaApiError && reason.status !== undefined) {
    return reason.message.includes(String(reason.status)) ? reason.message : `HTTP ${reason.status}: ${reason.message}`;
  }
  return reason instanceof Error ? reason.message : String(reason);
}

/** The names the flows give their sub-decisions, rule sets and custom objects, by URI or id. */
function referenceNames(flows: DecisionFlow[]): Map<string, string> {
  const names = new Map<string, string>();
  const visit = (steps: Step[]) => {
    for (const step of steps) {
      if (step.customObject?.uri) names.set(step.customObject.uri, step.customObject.name);
      if (step.ruleset?.id) names.set(step.ruleset.id, step.ruleset.name);
      for (const pn of step.nodes ?? []) if (pn.uri) names.set(pn.uri, pn.name);
      visit(extractSteps(step.onTrue));
      visit(extractSteps(step.onFalse));
      visit(step.steps ?? []);
      for (const bc of step.branchCases ?? []) visit(extractSteps(bc.onTrue));
      visit(extractSteps(step.defaultCase));
      for (const tc of step.abTestCases ?? []) visit(extractSteps(tc.onTrue));
    }
  };
  for (const f of flows) visit(f.flow?.steps ?? []);
  return names;
}

/** The node whose details are open: its id at selection time and its data. */
interface Selection {
  id: string;
  data: SidNodeData;
}

/** Whether the nodes decision tracing added are drawn (kept in this browser). */
const SHOW_TRACE_STEPS_KEY = 'mas-scorer:show-trace-steps';

export default function FlowDetailPage({ flowId: id }: FlowDetailPageProps) {
  const navigate = useNavigate();

  // A traced run opened from the Execute page (`?trace=<key>`): the page then
  // shows the decision revision that ran, not the current flow, so the run's
  // path lines up with the diagram.
  const [searchParams, setSearchParams] = useSearchParams();
  const traceKey = searchParams.get('trace');
  const traceRun = useMemo(() => (traceKey ? readTraceRun(traceKey) : null), [traceKey]);
  // A traced batch (`?batch=<key>`): the records drawn on the diagram as bands.
  const batchKey = searchParams.get('batch');
  const traceBatch = useMemo(() => (batchKey ? readTraceBatch(batchKey) : null), [batchKey]);
  // The decision revision that ran, when a run or a batch is shown.
  const ranSource = traceRun?.sourceURI ?? traceBatch?.sourceURI ?? null;
  const ranSourceRef = useRef(ranSource);
  ranSourceRef.current = ranSource;

  const [flow, setFlow] = useState<DecisionFlow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // The three caches are mutable Maps with stable identity. They are filled
  // in the background after the decision itself has rendered, and
  // `cacheVersion` is bumped when the sub-decisions are all in (the diagram
  // lays out the expanded graph once) and again only if rule set or REST API
  // badges arrive after that (the diagram patches them in without a new
  // layout). The reads behind them go through the session request cache, so
  // opening a flow again, or a flow sharing sub-decisions and rule sets with
  // one opened before, is served from memory.
  const [subDecisionCache] = useState<Map<string, DecisionFlow>>(new Map());
  const [restApiCache] = useState<Map<string, RestApiDefinitionDetail>>(new Map());
  const [ruleSetCache] = useState<Map<string, RuleSetBundle>>(new Map());
  const [cacheVersion, setCacheVersion] = useState(0);
  const [referencesLoading, setReferencesLoading] = useState(false);

  // References that could not be loaded. The diagram marks their nodes
  // "Unavailable" for as long as they stay here; the alert can be dismissed.
  const [loadFailures, setLoadFailures] = useState<LoadFailure[]>([]);
  const [failuresDismissed, setFailuresDismissed] = useState(false);
  // The flow id the running loads belong to, so a retry's late answers for a
  // flow the user has left are ignored.
  const currentIdRef = useRef(id);
  currentIdRef.current = id;

  // Side panel: the selected node and the traced variable.
  const [selection, setSelection] = useState<Selection | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [tracedVariable, setTracedVariable] = useState<string | null>(null);

  // What the diagram drew; the variable index and the jump lists use it.
  const [graph, setGraph] = useState<DiagramGraph | null>(null);
  const traceStepCount = useMemo(() => graph?.nodes.filter((n) => isMarkerNode(n.data)).length ?? 0, [graph]);

  // Code modal
  const [codeModal, setCodeModal] = useState<{ href: string; language: string } | null>(null);

  // Workflow history modal
  const [showWorkflowHistory, setShowWorkflowHistory] = useState(false);
  // The trace generator
  const [showTraceGenerator, setShowTraceGenerator] = useState(false);
  // Nodes decision tracing added are left out of the drawing unless asked for.
  const [showTraceSteps, setShowTraceSteps] = useState(() => {
    try {
      return localStorage.getItem(SHOW_TRACE_STEPS_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggleTraceSteps = (on: boolean) => {
    setShowTraceSteps(on);
    try {
      localStorage.setItem(SHOW_TRACE_STEPS_KEY, on ? '1' : '0');
    } catch {
      /* blocked: the choice lasts until the page is left */
    }
  };
  const reloadFlow = useCallback(() => {
    if (!id) return;
    getDecision(id, { refresh: true })
      .then((data) => {
        if (currentIdRef.current !== id || ranSourceRef.current) return;
        setFlow(data);
        void loadReferences(data, () => currentIdRef.current === id);
      })
      .catch(() => {
        /* the page keeps the version it shows; a reload brings the new one */
      });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch main decision
  useEffect(() => {
    if (!id) return;
    let active = true;
    setLoading(true);
    setError('');
    setSelection(null);
    setFocusRequest(null);
    setTracedVariable(null);
    setLoadFailures([]);
    setFailuresDismissed(false);

    // A revision carries its own ID; the page, its header and the MAS lookup
    // need the decision's.
    (ranSource ? getDecisionRevision(ranSource).then((rev) => ({ ...rev, id })) : getDecision(id))
      .then((data) => {
        if (!active) return;
        setFlow(data);
        void loadReferences(data, () => active);
      })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id, ranSource]); // eslint-disable-line react-hooks/exhaustive-deps

  // A document shown from the session cache is refreshed in the background
  // once it is older than a minute; when SAS Intelligent Decisioning has a
  // newer version, put it on screen.
  useEffect(() => {
    if (!id) return;
    const flowKey = decisionCacheKey(decisionUri(id));
    return subscribeRequestCache((key, value) => {
      // While a run is played the page shows the revision that ran; a newer
      // current flow must not replace it.
      if (key === flowKey && !ranSourceRef.current) {
        const updated = value as DecisionFlow;
        setFlow(updated);
        void loadReferences(updated, () => currentIdRef.current === id);
        return;
      }
      let changed = false;
      for (const uri of subDecisionCache.keys()) {
        if (key === decisionCacheKey(uri)) {
          subDecisionCache.set(uri, value as DecisionFlow);
          changed = true;
        }
      }
      for (const rsId of ruleSetCache.keys()) {
        if (key === ruleSetBundleCacheKey(rsId)) {
          ruleSetCache.set(rsId, value as RuleSetBundle);
          changed = true;
        }
      }
      for (const uri of restApiCache.keys()) {
        if (key === restApiDefinitionCacheKey(uri)) {
          restApiCache.set(uri, value as RestApiDefinitionDetail);
          changed = true;
        }
      }
      if (changed) setCacheVersion((v) => v + 1);
    });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Pipelined: the sub-decisions are read breadth-first, and the rule sets and
   * REST API definitions of every level are requested as soon as that level
   * has arrived instead of after the last one. The expanded structure is
   * published once when the sub-decisions are complete; badges that arrive
   * later are published with one more bump. The `finally` runs even if a
   * request rejects, so whatever did load still reaches the diagram.
   * Rejected reads are collected into `loadFailures` as they settle.
   */
  async function loadReferences(decision: DecisionFlow, isActive: () => boolean) {
    setReferencesLoading(true);
    const tails: Promise<void>[] = [];
    // Set when a badge lands in a cache the diagram has not been told about.
    let badgesPending = false;
    const markBadge = () => { badgesPending = true; };
    const onFailed = (kind: LoadFailure['kind'], refs: string[], reasons: unknown[]) => {
      if (!isActive() || refs.length === 0) return;
      const names = referenceNames([decision, ...subDecisionCache.values()]);
      const added = refs.map((ref, i) => ({ ref, kind, name: names.get(ref) ?? ref, message: failureMessage(reasons[i]) }));
      setLoadFailures((prev) => [...prev.filter((f) => !refs.includes(f.ref)), ...added]);
      setFailuresDismissed(false);
    };
    const startTails = (flows: DecisionFlow[]) => {
      tails.push(fetchRestApiDefinitions(flows, markBadge, onFailed), fetchRuleSets(flows, markBadge, onFailed));
    };
    try {
      startTails([decision]);
      await fetchSubDecisions(decision, startTails, onFailed);
    } finally {
      if (isActive()) {
        badgesPending = false;
        setCacheVersion((v) => v + 1);
      }
    }
    try {
      await Promise.allSettled(tails);
    } finally {
      if (isActive()) {
        setReferencesLoading(false);
        if (badgesPending) setCacheVersion((v) => v + 1);
      }
    }
  }

  type FailureSink = (kind: LoadFailure['kind'], refs: string[], reasons: unknown[]) => void;

  /** Rejected results of one allSettled burst, as parallel lists of refs and reasons. */
  function rejected<T>(refs: string[], results: PromiseSettledResult<T>[]): [string[], unknown[]] {
    const failedRefs: string[] = [];
    const reasons: unknown[] = [];
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        failedRefs.push(refs[i]);
        reasons.push(result.reason);
      }
    });
    return [failedRefs, reasons];
  }

  /**
   * Breadth-first: one request burst per nesting level, deduplicated against
   * the cache, so sibling subtrees load together and a grandchild shared by
   * two children is fetched once. `onLevel` gets every level as it arrives.
   */
  async function fetchSubDecisions(
    decision: DecisionFlow, onLevel: (flows: DecisionFlow[]) => void, onFailed: FailureSink,
  ) {
    let frontier: DecisionFlow[] = [decision];
    for (let depth = 0; depth < MAX_SUB_DECISION_DEPTH && frontier.length > 0; depth++) {
      // Levels already in the cache are walked too (without a request), so a
      // retry or a refresh reaches what failed further down.
      const uris = new Set<string>();
      const cached = new Set<DecisionFlow>();
      for (const f of frontier) {
        for (const uri of collectSubDecisionUris(f.flow?.steps ?? [])) {
          const known = subDecisionCache.get(uri);
          if (known) cached.add(known);
          else uris.add(uri);
        }
      }
      const newUris = [...uris];
      if (newUris.length === 0 && cached.size === 0) return;

      const results = await Promise.allSettled(newUris.map((uri) => getDecisionRevision(uri)));
      frontier = [...cached];
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') {
          subDecisionCache.set(newUris[i], result.value);
          frontier.push(result.value);
        }
      });
      onFailed('Sub-decision', ...rejected(newUris, results));
      if (frontier.length > 0) onLevel(frontier);
    }
  }

  /** Fetch the REST API definitions used by these flows. */
  async function fetchRestApiDefinitions(flows: DecisionFlow[], onLoaded: () => void, onFailed: FailureSink) {
    const uris = new Set<string>();
    for (const f of flows) {
      for (const uri of collectCustomObjectUris(f.flow?.steps ?? [], REST_API_DEFINITION_TYPE)) {
        if (!restApiCache.has(uri)) uris.add(uri);
      }
    }
    const newUris = [...uris];
    if (newUris.length === 0) return;

    const results = await Promise.allSettled(newUris.map((uri) => getRestApiDefinitionByUri(uri)));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        restApiCache.set(newUris[i], result.value);
        onLoaded();
      }
    });
    onFailed('REST API definition', ...rejected(newUris, results));
  }

  /** Fetch the rule sets used by these flows. */
  async function fetchRuleSets(flows: DecisionFlow[], onLoaded: () => void, onFailed: FailureSink) {
    const ids = new Set<string>();
    for (const f of flows) {
      for (const rsId of collectRuleSetIds(f.flow?.steps ?? [])) {
        if (!ruleSetCache.has(rsId)) ids.add(rsId);
      }
    }
    const newIds = [...ids];
    if (newIds.length === 0) return;

    const results = await Promise.allSettled(newIds.map((rsId) => getRuleSetBundle(rsId)));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        ruleSetCache.set(newIds[i], result.value);
        onLoaded();
      }
    });
    onFailed('Rule set', ...rejected(newIds, results));
  }

  /** Read the failed references again; what loaded before is kept. */
  const handleRetry = () => {
    if (!flow) return;
    const flowId = id;
    setLoadFailures([]);
    setFailuresDismissed(false);
    void loadReferences(flow, () => currentIdRef.current === flowId);
  };

  const unavailableRefs = useMemo(() => new Set(loadFailures.map((f) => f.ref)), [loadFailures]);

  /* ---- Selection, variable trace ---- */

  const panelOpen = !!selection || !!tracedVariable;

  const handleNodeSelect = useCallback((data: SidNodeData, nodeId: string, via: SelectVia) => {
    let mode: FocusRequest['mode'];
    if (via === 'find' || via === 'jump') mode = 'fit';
    else if (!panelOpen) mode = 'center';
    else mode = 'reveal';
    setSelection({ id: nodeId, data });
    setFocusRequest((prev) => ({ id: nodeId, mode, seq: (prev?.seq ?? 0) + 1 }));
  }, [panelOpen]);

  // Node ids are positions in the converted graph, so they move when
  // sub-decisions expand; follow the selected node by its step and label.
  const selectedId = useMemo(() => {
    if (!selection || !graph) return selection?.id ?? null;
    const same = (n: { data: SidNodeData }) => n.data.step === selection.data.step && n.data.label === selection.data.label;
    const atId = graph.nodes.find((n) => n.id === selection.id);
    if (atId && same(atId)) return atId.id;
    return graph.nodes.find(same)?.id ?? null;
  }, [selection, graph]);

  const handleTraceVariable = useCallback((name: string) => {
    setTracedVariable((current) => (current && variableKey(current) === variableKey(name) ? null : name));
  }, []);
  const clearTrace = useCallback(() => setTracedVariable(null), []);

  const closePanel = useCallback(() => {
    if (selection) setSelection(null);
    else setTracedVariable(null);
  }, [selection]);
  // Escape undoes the latest layer first: the trace, then the node details.
  const escapePanel = useCallback(() => {
    if (tracedVariable) setTracedVariable(null);
    else setSelection(null);
  }, [tracedVariable]);

  const usageIndex = useMemo(() => {
    if (!graph || !flow) return null;
    void cacheVersion; // rule sets fill the cache in place
    const signatures = [flow.signature ?? [], ...[...subDecisionCache.values()].map((f) => f.signature ?? [])];
    return buildVariableUsageIndex(graphUsageNodes(graph.nodes), signatures, ruleSetCache);
  }, [graph, flow, subDecisionCache, ruleSetCache, cacheVersion]);

  const roles = useMemo<ReadonlyMap<string, TraceRole> | null>(
    () => (tracedVariable && usageIndex ? traceRoles(usageIndex, tracedVariable) : null),
    [tracedVariable, usageIndex],
  );

  const trace = useMemo<TraceInfo | null>(() => {
    if (!tracedVariable || !roles || !graph) return null;
    const usage = usageIndex?.byVariable.get(variableKey(tracedVariable));
    const info: TraceInfo = { variable: usage?.name ?? tracedVariable, logic: [], mapped: [], notChecked: [] };
    for (const entry of finderEntries(graph.nodes, graph.groups)) {
      const role = roles.get(entry.id);
      if (!role) continue;
      const item: TraceListItem = { id: entry.id, label: entry.label, typeLabel: entry.typeLabel, path: entry.path, role };
      if (role === 'unknown') info.notChecked.push(item);
      else if (role.startsWith('mapped')) info.mapped.push(item);
      else info.logic.push(item);
    }
    return info;
  }, [tracedVariable, roles, graph, usageIndex]);

  /* ---- Played run ---- */

  /* ---- Traced batch ---- */

  // The graph the replays walk; one object while the diagram's graph is the same.
  const flowGraph = useMemo<FlowGraph | null>(() => (graph ? { nodes: graph.nodes, edges: graph.edges } : null), [graph]);

  const batchRows = useMemo(
    () =>
      traceBatch?.records.map((r) => {
        const value = r.outputs ? findTraceValue(r.outputs) : null;
        return { rows: value ? parseTrace(value).rows : null };
      }) ?? null,
    [traceBatch],
  );
  const aggregate = useMemo(
    () => (batchRows && flowGraph ? aggregateTraces(flowGraph, batchRows) : null),
    [batchRows, flowGraph],
  );

  // Rule coverage counts rules in the rule set versions the revision uses;
  // the same versions' rules feed the Sankey views and the funnel.
  const { ruleSets: coverageRuleSets, bundles: coverageBundles } = useCoverageRuleSets(flowGraph, !!traceBatch);

  const [recordsSelection, setRecordsSelection] = useState<RecordSelection | null>(null);
  // Records being saved as scenarios, and the list to return to.
  const [scenarioSave, setScenarioSave] = useState<{ records: number[]; from: RecordSelection } | null>(null);
  // A record of the batch being played: the list it was opened from and its place in it.
  const [playing, setPlaying] = useState<{ list: number[]; pos: number; nodeId: string | null; from: RecordSelection | null } | null>(null);
  useEffect(() => { setPlaying(null); setRecordsSelection(null); }, [batchKey]);

  const batchRun = useMemo<TraceRun | null>(() => {
    if (!traceBatch || !playing) return null;
    const rec = traceBatch.records[playing.list[playing.pos]];
    if (!rec?.outputs) return null;
    return {
      key: '', sourceURI: traceBatch.sourceURI, decisionId: traceBatch.decisionId,
      moduleName: `${traceBatch.moduleName}, row ${rec.row}`, at: traceBatch.at, inputs: rec.inputs, outputs: rec.outputs,
    };
  }, [traceBatch, playing]);
  const activeRun = traceRun ?? batchRun;

  const population = useMemo<DiagramPopulation | null>(() => {
    if (!aggregate || playing) return null;
    const nodeCounts = new Map([...aggregate.nodeRecords].map(([k, v]) => [k, v.length]));
    const edgeCounts = new Map([...aggregate.edgeRecords].map(([k, v]) => [k, v.length]));
    return { nodeCounts, edgeCounts, total: aggregate.traced };
  }, [aggregate, playing]);

  const { replayResult, frames } = useTracePlayback(activeRun?.outputs ?? null, flowGraph);

  const [playIndex, setPlayIndex] = useState(0);
  useEffect(() => setPlayIndex(0), [traceKey]);
  // A record opened from a node starts at that node.
  useEffect(() => {
    if (!playing) return;
    const at = playing.nodeId ? frames.findIndex((f) => f.nodeId === playing.nodeId) : -1;
    setPlayIndex(at >= 0 ? at : 0);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps -- only another record moves the player; new frames of the same one keep its place
  const frame = frames.length > 0 ? frames[Math.min(playIndex, frames.length - 1)] : null;

  const diagramReplay = useMemo<DiagramReplay | null>(
    () => (frame ? { visited: frame.visited, current: frame.nodeId, edges: frame.edges } : null),
    [frame],
  );

  const handlePlayIndex = useCallback((index: number) => {
    const next = frames[Math.max(0, Math.min(index, frames.length - 1))];
    if (!next) return;
    setPlayIndex(Math.max(0, Math.min(index, frames.length - 1)));
    setFocusRequest((prev) => ({ id: next.nodeId, mode: 'reveal', seq: (prev?.seq ?? 0) + 1 }));
  }, [frames]);

  // The page reads another decision revision then, which replaces its content.
  const focusPage = () => document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });

  const stopPlaying = useCallback(() => {
    focusPage();
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('trace');
      return next;
    });
  }, [setSearchParams]);

  const closeBatch = useCallback(() => {
    focusPage();
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('batch');
      return next;
    });
  }, [setSearchParams]);

  // Bumped when a run starts playing: the player takes the focus.
  const [playerFocus, setPlayerFocus] = useState(0);
  useEffect(() => { if (traceRun) setPlayerFocus((n) => n + 1); }, [traceRun]);

  const playRecord = useCallback((record: number, list: number[], nodeId: string | null) => {
    const pos = Math.max(0, list.indexOf(record));
    setPlaying({ list, pos, nodeId, from: recordsSelection });
    setRecordsSelection(null);
    setPlayerFocus((n) => n + 1);
  }, [recordsSelection]);

  // Back from a played record to the records list it was opened from.
  const backToRecords = useCallback(() => {
    setRecordsSelection(playing?.from ?? null);
    setPlaying(null);
  }, [playing]);

  /* ---- Rule set panel (a played run or a batch) ---- */

  // The rule set step a node stands for, when it is one (trace steps left out).
  const ruleSetNode = useCallback((nodeId: string) => {
    const n = flowGraph?.nodes.find((x) => x.id === nodeId);
    const rs = n && n.data.nodeType === 'ruleset' && !isMarkerNode(n.data) ? n.data.step?.ruleset : null;
    return n && rs ? { nodeId, label: n.data.label, ruleSetId: rs.id, versionId: rs.versionId ?? null } : null;
  }, [flowGraph]);
  const [rsPanel, setRsPanel] = useState<{ nodeId: string; focusSeq: number } | null>(null);
  const [followPlayer, setFollowPlayer] = useState(true);
  const [sankeyFocus, setSankeyFocus] = useState<{ ruleSetId: string; seq: number } | null>(null);
  useEffect(() => { setRsPanel(null); }, [batchKey, traceKey]);
  // While following, the panel shows the rule set step the player is at.
  const rsNodeId = rsPanel && ranSource
    ? (followPlayer && frame && ruleSetNode(frame.nodeId) ? frame.nodeId : rsPanel.nodeId)
    : null;
  const rsInfo = rsNodeId ? ruleSetNode(rsNodeId) : null;
  const rsPlayed = useMemo(() => {
    if (!rsNodeId || !replayResult || !activeRun) return null;
    const visits: RuleSetVisit[] = replayResult.steps
      .filter((st) => st.nodeId === rsNodeId)
      .map((st) => ({ traced: !!st.ruleset?.row, rules: st.ruleset?.rules ?? [], values: st.values }));
    const rec = playing && traceBatch ? traceBatch.records[playing.list[playing.pos]] : null;
    return { label: rec ? `Row ${rec.row}` : 'This run', visits };
  }, [rsNodeId, replayResult, activeRun, playing, traceBatch]);
  const openInside = useCallback((ruleSetId: string) => {
    setPlaying(null);
    setSankeyFocus((prev) => ({ ruleSetId, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  // With a run or a batch shown, a rule set node opens what happened inside
  // it (a played run moves there); another node in a batch lists its rows.
  // Otherwise a node opens its details.
  const handleDiagramNodeSelect = useCallback((data: SidNodeData, nodeId: string, via: SelectVia) => {
    const byUser = via === 'pointer' || via === 'keyboard';
    if (byUser && ranSource && ruleSetNode(nodeId)) {
      setRsPanel((prev) => ({ nodeId, focusSeq: (prev?.focusSeq ?? 0) + 1 }));
      if (!population) {
        const at = frames.findIndex((f) => f.nodeId === nodeId);
        if (at >= 0) setPlayIndex(at);
      }
      return;
    }
    if (population && byUser) {
      setRecordsSelection({ kind: 'node', nodeId });
      return;
    }
    handleNodeSelect(data, nodeId, via);
  }, [ranSource, ruleSetNode, population, frames, handleNodeSelect]);

  const handleJumpToNode = useCallback((nodeId: string) => {
    const node = graph?.nodes.find((n) => n.id === nodeId);
    if (node) handleNodeSelect(node.data, node.id, 'jump');
  }, [graph, handleNodeSelect]);

  const handleViewCode = useCallback((href: string, language: string) => {
    setCodeModal({ href, language });
  }, []);

  if (loading) {
    return <Loading message="Loading decision flow..." />;
  }

  if (error) {
    return (
      <div className="flow-detail">
        <div className="flow-detail__alert">
          <Alert variant="error">{error}</Alert>
        </div>
        <Button variant="tertiary" size="small" icon={BACK_ICON} onClick={() => navigate('/flows')}>
          Back to list
        </Button>
      </div>
    );
  }

  if (!flow) return null;

  const failureCount = loadFailures.length;

  return (
    <div className={`flow-detail${panelOpen ? ' flow-detail--panel-open' : ''}`}>
      <nav className="flow-detail__crumbs" aria-label="Breadcrumb">
        <ol className="sas-breadcrumbs">
          <li className="sas-breadcrumbs__item">
            <button type="button" className="sas-breadcrumbs__link" onClick={() => navigate('/flows')}>Decision flows</button>
            <span className="sas-breadcrumbs__separator" aria-hidden="true">›</span>
          </li>
          <li className="sas-breadcrumbs__item">
            <span className="sas-breadcrumbs__current" aria-current="page">{flow.name}</span>
          </li>
        </ol>
      </nav>

      <FlowHeader
        flow={flow}
        subDecisionCache={subDecisionCache}
        restApiCache={restApiCache}
        ruleSetCache={ruleSetCache}
        onShowWorkflowHistory={() => setShowWorkflowHistory(true)}
        onAddTracing={ranSource ? undefined : () => setShowTraceGenerator(true)}
        tracedVariable={tracedVariable}
        onTraceVariable={handleTraceVariable}
      />

      {referencesLoading && (
        <p className="flow-detail__loading-hint" role="status">
          Loading sub-decisions and referenced objects...
        </p>
      )}

      {traceKey && !traceRun && (
        <div className="flow-detail__alert">
          <Alert
            variant="warning"
            title="The played run is not available"
            actions={<Button variant="secondary" size="small" onClick={stopPlaying}>Show the current flow</Button>}
          >
            Played runs are kept in the browser tab they were run in, until it closes. Run the decision again on
            the Execute page and choose Open on the flow page.
          </Alert>
        </div>
      )}

      {batchKey && !traceBatch && (
        <div className="flow-detail__alert">
          <Alert
            variant="warning"
            title="The batch is not available"
            actions={<Button variant="secondary" size="small" onClick={closeBatch}>Show the current flow</Button>}
          >
            Traced batches are kept in the browser tab they were run in; a large one is lost when the page is
            reloaded. Run the batch again and choose Flow of records.
          </Alert>
        </div>
      )}

      {traceBatch && (
        <p className="flow-detail__loading-hint" role="note">
          Showing revision {flow.majorRevision}.{flow.minorRevision}
          {!traceBatch.fromTable
            ? `, the one the module ${traceBatch.moduleName} was published from`
            : traceBatch.sourceURI.includes('/revisions/')
              ? ', the one the records name'
              : ''}
          , with {traceBatch.source}. Select a node or a link to list its rows; select a rule set to see its rules.{' '}
          <button type="button" className="trace-pop__link" onClick={closeBatch}>Close the batch</button>
        </p>
      )}

      {/* Kept while a record plays, so going back finds the view as it was. */}
      {traceBatch && aggregate && flowGraph && (
        <div hidden={!!playing}>
          <TracePopulation
            batch={traceBatch}
            aggregate={aggregate}
            graph={flowGraph}
            bundles={coverageBundles}
            ruleSets={coverageRuleSets}
            revision={`${flow.majorRevision}.${flow.minorRevision}`}
            onShowRecords={setRecordsSelection}
            onJumpToNode={handleJumpToNode}
            sankeyFocus={sankeyFocus}
          />
        </div>
      )}

      {traceBatch && aggregate && flowGraph && recordsSelection && (
        <RecordsDialog
          batch={traceBatch}
          aggregate={aggregate}
          graph={flowGraph}
          selection={recordsSelection}
          onPlay={playRecord}
          onSaveScenarios={traceBatch.moduleId && traceBatch.stepId ? (records) => {
            setScenarioSave({ records, from: recordsSelection });
            setRecordsSelection(null);
          } : undefined}
          onClose={() => setRecordsSelection(null)}
        />
      )}

      {traceBatch && scenarioSave && (
        <TraceScenarioSave
          batch={traceBatch}
          records={scenarioSave.records}
          onClose={() => {
            setRecordsSelection(scenarioSave.from);
            setScenarioSave(null);
          }}
        />
      )}

      {traceRun && (
        <p className="flow-detail__loading-hint" role="note">
          Showing revision {flow.majorRevision}.{flow.minorRevision}, the one the module {traceRun.moduleName} was
          published from, with the path of the played run. Select a rule set on the path to see which of its rules fired.
        </p>
      )}

      {failureCount > 0 && !failuresDismissed && (
        <div className="flow-detail__alert">
          <Alert
            variant="warning"
            title={`${failureCount} referenced object${failureCount === 1 ? '' : 's'} could not be loaded`}
            dismissible
            onClose={() => setFailuresDismissed(true)}
            actions={(
              <>
                <Button variant="secondary" size="small" onClick={handleRetry} loading={referencesLoading}>
                  Retry
                </Button>
                <CopyFailureDetails message={loadFailures[0].message} />
              </>
            )}
          >
            <p className="flow-detail__failure-intro">
              Their nodes are marked &ldquo;Unavailable&rdquo;: a sub-decision is not expanded and a rule set or
              REST API node has no badges, so the diagram may be missing parts of this decision.
            </p>
            <ul className="flow-detail__failure-list">
              {loadFailures.map((f) => (
                <li key={f.ref}>
                  <strong>{f.kind}</strong> {f.name}: {f.message}
                </li>
              ))}
            </ul>
          </Alert>
        </div>
      )}

      <FlowDiagram
        flow={flow}
        subDecisionCache={subDecisionCache}
        restApiCache={restApiCache}
        ruleSetCache={ruleSetCache}
        cacheVersion={cacheVersion}
        unavailableRefs={unavailableRefs}
        selectedId={selectedId}
        focusRequest={focusRequest}
        traceRoles={roles}
        replay={diagramReplay}
        population={population}
        onEdgeSelect={(edgeId) => setRecordsSelection({ kind: 'edge', edgeId })}
        hideTraceSteps={!showTraceSteps}
        toolbarExtra={(
          <>
            {traceStepCount > 0 && (
              <label className="flow-detail__trace-steps" title="Show the nodes Add tracing put into the decision to write the trace">
                <input type="checkbox" checked={showTraceSteps} onChange={(e) => toggleTraceSteps(e.target.checked)} />
                Show trace steps <span className="flow-detail__trace-steps-count">({traceStepCount})</span>
              </label>
            )}
            {activeRun && replayResult && frames.length > 0 && (
              <TracePlayer
                run={activeRun}
                frames={frames}
                status={replayResult.status}
                index={Math.min(playIndex, frames.length - 1)}
                onIndex={handlePlayIndex}
                onClose={playing ? backToRecords : stopPlaying}
                closeLabel={playing ? (playing.from ? 'Back to the list' : 'Stop playing') : undefined}
                focusRequest={playerFocus || undefined}
                strip={playing && traceBatch ? {
                  label: `Row ${traceBatch.records[playing.list[playing.pos]]?.row ?? ''}${traceBatch.records[playing.list[playing.pos]]?.label ? ` (${traceBatch.records[playing.list[playing.pos]].label})` : ''} · ${playing.pos + 1} of ${playing.list.length}`,
                  onPrevious: playing.pos > 0 ? () => setPlaying({ ...playing, pos: playing.pos - 1, nodeId: playing.nodeId }) : undefined,
                  onNext: playing.pos < playing.list.length - 1 ? () => setPlaying({ ...playing, pos: playing.pos + 1, nodeId: playing.nodeId }) : undefined,
                } : undefined}
              />
            )}
            {trace && <TraceSummaryBar trace={trace} onClear={clearTrace} />}
          </>
        )}
        onNodeSelect={handleDiagramNodeSelect}
        onGraphChange={setGraph}
      />

      {rsInfo && (
        <div className="flow-detail__rs-panel">
          <RuleSetPanel
            {...rsInfo}
            aggregate={traceBatch ? aggregate : null}
            played={rsPlayed}
            focusSeq={rsPanel?.focusSeq}
            follow={followPlayer}
            onFollow={setFollowPlayer}
            onShowRecords={traceBatch && aggregate ? setRecordsSelection : undefined}
            onOpenInside={traceBatch && aggregate ? openInside : undefined}
            onShowDetails={() => {
              const node = graph?.nodes.find((n) => n.id === rsInfo.nodeId);
              if (node) handleNodeSelect(node.data, node.id, 'pointer');
            }}
            onClose={() => setRsPanel(null)}
          />
        </div>
      )}

      {panelOpen && (
        <FlowSidePanel
          nodeData={selection?.data ?? null}
          nodeId={selectedId}
          restApiCache={restApiCache}
          ruleSetCache={ruleSetCache}
          onClose={closePanel}
          onEscape={escapePanel}
          onViewCode={handleViewCode}
          trace={trace}
          onTraceVariable={handleTraceVariable}
          onClearTrace={clearTrace}
          onJumpToNode={handleJumpToNode}
        />
      )}

      {codeModal && (
        <FlowCodeModal
          href={codeModal.href}
          language={codeModal.language}
          onClose={() => setCodeModal(null)}
        />
      )}

      {showWorkflowHistory && flow && (
        <WorkflowHistoryModal
          decisionId={flow.id}
          workflowName={flow.properties?.workflowName as string | undefined}
          onClose={() => setShowWorkflowHistory(false)}
        />
      )}
      {showTraceGenerator && flow && (
        <TraceGeneratorDialog
          decisionId={flow.id}
          decisionName={flow.name}
          onClose={() => setShowTraceGenerator(false)}
          onDone={reloadFlow}
        />
      )}
    </div>
  );
}
