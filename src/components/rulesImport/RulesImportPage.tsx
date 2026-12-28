// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Business Rules Import — upload a SAS Intelligent Decisioning rule-set CSV,
 * validate it client-side with per-cell highlighting, edit inline, run server
 * pre-flight checks (create vs update, folder existence), then import via
 * POST /businessRules/rules and map the multipart response back into the grid.
 * Rejected rule sets can be fixed and re-imported alone.
 *
 * UX: step-wizard flow (like the Schema → Code page) — one panel at a time
 * with a step nav on top.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '../layout/Layout';
import { Button } from '../common/Button';
import { Badge } from '../common/Badge';
import { Alert } from '../common/Alert';
import { StepNav } from '../common/StepNav';
import { FileIntake, FileIntakeMode } from '../common/FileIntake';
import { useSasAuth } from '../../auth';
import { RulesGrid } from './RulesGrid';
import { ImportConfirmDialog, ConfirmEntry } from './ImportConfirmDialog';
import { ImportResultPanel, ImportedRuleSetLink } from './ImportResultPanel';
import { parseCsv, serializeCsv, stripBom, downloadTextFile } from '../../utils/csv';
import {
  mapHeader,
  loadRows,
  groupRuleSets,
  validateRows,
  autoFixNormalizable,
} from '../../utils/rulesImport/validate';
import { acceptedRuleSetIds, interpretImportResponse } from '../../utils/rulesImport/multipart';
import { findRuleSets, postRulesCsv, runPreflight } from '../../api/businessRulesImport';
import { getFolderByPath } from '../../api/folders';
import { traceImportedRuleSet } from '../../api/traceGenerator';
import { addTraceRows, hasTraceEntry } from '../../utils/rulesImport/traceRows';
import { COL, ROWS_PER_PAGE } from '../../utils/rulesImport/constants';
import { scrollBehavior } from '../../utils/scrollBehavior';
import {
  RULE_CSV_COLUMNS,
  CellIssue,
  HeaderMapResult,
  ImportOutcome,
  ImportPhase,
  PreflightState,
  RuleSetGroup,
} from '../../types/rulesImport';

const HEADER_LINE = RULE_CSV_COLUMNS.join(',');

interface TraceWriteLine {
  name: string;
  text: string;
  error?: boolean;
}

interface TraceWriteState {
  running: boolean;
  /** What is being written now. */
  current: string | null;
  lines: TraceWriteLine[];
}

type WizardStep = 'upload' | 'review' | 'checks' | 'import';

export const RulesImportPage: React.FC = () => {
  const { isAuthenticated } = useSasAuth();

  const [activeStep, setActiveStep] = useState<WizardStep>('upload');
  const [fileName, setFileName] = useState<string | null>(null);
  const [headerMap, setHeaderMap] = useState<HeaderMapResult | null>(null);
  const [rows, setRows] = useState<string[][]>([]);
  const [fileIssues, setFileIssues] = useState<CellIssue[]>([]);
  const [preflight, setPreflight] = useState<PreflightState | null>(null);
  // True while the server checks are re-run after an import (see handleConfirmImport).
  const [refreshingChecks, setRefreshingChecks] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  // Ids from the Accepted-csv part of the last import response (key → id).
  const [acceptedIds, setAcceptedIds] = useState<Map<string, string>>(new Map());
  const [retryScope, setRetryScope] = useState<number[] | null>(null);
  const [phase, setPhase] = useState<ImportPhase>('empty');
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editedRows, setEditedRows] = useState<Set<number>>(new Set());
  // The trace actions written after an import (rule sets with the trace entry rule).
  const [traceWrite, setTraceWrite] = useState<TraceWriteState | null>(null);
  const [page, setPage] = useState(0);
  const [onlyIssueRows, setOnlyIssueRows] = useState(false);
  // CSV pasted into Paste text, read by Validate & Continue.
  const [pastedCsv, setPastedCsv] = useState('');
  const [intakeMode, setIntakeMode] = useState<FileIntakeMode>('upload');
  // Cell targeted by "Next error" — highlighted, scrolled into view (both
  // axes), and given keyboard focus. The nonce re-triggers the scroll even
  // when the same target is hit again.
  const [focusTarget, setFocusTarget] = useState<{ row: number; col: number | null; nonce: number } | null>(null);
  const lastErrorJumpRef = useRef<number>(-1);

  // ---- Derived validation state ----
  // groups first: validateRows reuses it instead of grouping the file a second time.
  const groups = useMemo(() => groupRuleSets(rows), [rows]);
  const clientIssues = useMemo(() => [...fileIssues, ...validateRows(rows, groups)], [rows, groups, fileIssues]);
  const groupSignature = useMemo(() => JSON.stringify(groups.map((g) => g.key).sort()), [groups]);
  const preflightStale = preflight !== null && preflight.forSignature !== groupSignature;
  const serverIssues = useMemo(() => outcome?.serverIssues ?? [], [outcome]);

  // Rule sets whose CSV ruleset_id differs from the id of the rule set that
  // already exists in the target folder — the service rejects those with 400
  // (it tries to CREATE under the unknown id and collides with the name).
  const idConflicts = useMemo(() => {
    if (preflight === null || preflightStale) return [];
    return groups.filter((group) => {
      const result = preflight.results.find((r) => r.key === group.key);
      return (
        result?.action === 'update' &&
        result.existingRuleSetId !== undefined &&
        group.rulesetId !== null &&
        group.rulesetId.toLowerCase() !== result.existingRuleSetId.toLowerCase()
      );
    });
  }, [groups, preflight, preflightStale]);

  const idConflictIssues = useMemo(
    (): CellIssue[] =>
      idConflicts.map((group) => ({
        ruleId: 'P-06',
        row: group.rowIndexes[0],
        col: COL.RULESET_ID,
        severity: 'error',
        source: 'preflight',
        message:
          'ruleset_id does not match the rule set that already exists in this folder — the service rejects the import. Clear the ids to update it by name.',
        ruleSetKey: group.key,
      })),
    [idConflicts]
  );

  const allIssues = useMemo(
    () => [
      ...clientIssues,
      ...(preflight !== null && !preflightStale ? preflight.issues : []),
      ...idConflictIssues,
      ...serverIssues,
    ],
    [clientIssues, preflight, preflightStale, idConflictIssues, serverIssues]
  );

  // Issues per grid row (row-level and cell-level together); the grid splits
  // them by column inside its memoized row component.
  const issuesByRow = useMemo(() => {
    const index = new Map<number, CellIssue[]>();
    for (const issue of allIssues) {
      if (issue.row < 0) continue;
      const list = index.get(issue.row) ?? [];
      list.push(issue);
      index.set(issue.row, list);
    }
    return index;
  }, [allIssues]);

  const fileLevelIssues = useMemo(() => allIssues.filter((i) => i.row < 0), [allIssues]);

  const counts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    let infos = 0;
    for (const issue of allIssues) {
      if (issue.severity === 'error') errors++;
      else if (issue.severity === 'warning') warnings++;
      else infos++;
    }
    return { errors, warnings, infos };
  }, [allIssues]);

  const scopeSet = useMemo(() => (retryScope === null ? null : new Set(retryScope)), [retryScope]);

  /** Client errors that block the next import (file-level always counts; row-level only within scope). */
  const scopedErrorCount = useMemo(
    () =>
      clientIssues.filter(
        (i) => i.severity === 'error' && (i.row < 0 || scopeSet === null || scopeSet.has(i.row))
      ).length,
    [clientIssues, scopeSet]
  );

  const rowsWithIssues = useMemo(() => {
    const set = new Set<number>();
    for (const issue of allIssues) {
      if (issue.row >= 0) set.add(issue.row);
    }
    return set;
  }, [allIssues]);

  const errorRows = useMemo(() => {
    const set = new Set<number>();
    for (const issue of allIssues) {
      if (issue.row >= 0 && issue.severity === 'error') set.add(issue.row);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [allIssues]);

  // Filtered (unpaged) row list, then the current page slice
  const filteredRowIndexes = useMemo(() => {
    const all = rows.map((_, i) => i);
    return onlyIssueRows ? all.filter((i) => rowsWithIssues.has(i)) : all;
  }, [rows, onlyIssueRows, rowsWithIssues]);

  const pageCount = Math.max(1, Math.ceil(filteredRowIndexes.length / ROWS_PER_PAGE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleRowIndexes = useMemo(
    () => filteredRowIndexes.slice(currentPage * ROWS_PER_PAGE, (currentPage + 1) * ROWS_PER_PAGE),
    [filteredRowIndexes, currentPage]
  );

  const scopeGroups = useMemo(
    () => (scopeSet === null ? groups : groups.filter((g) => g.rowIndexes.some((r) => scopeSet.has(r)))),
    [groups, scopeSet]
  );

  const scopeLabel =
    retryScope === null
      ? `all ${groups.length} rule set${groups.length === 1 ? '' : 's'}`
      : `${scopeGroups.length} previously rejected rule set${scopeGroups.length === 1 ? '' : 's'}`;

  const scopedIdConflictCount = useMemo(
    () => idConflicts.filter((g) => scopeSet === null || g.rowIndexes.some((r) => scopeSet.has(r))).length,
    [idConflicts, scopeSet]
  );

  const importBlockedReason = useMemo((): string | null => {
    if (rows.length === 0) return 'Upload a CSV file first.';
    if (scopedErrorCount > 0)
      return `Fix ${scopedErrorCount} validation error${scopedErrorCount === 1 ? '' : 's'} before importing.`;
    if (!isAuthenticated) return 'Log in to run server checks and import.';
    if (preflight === null || preflightStale) return 'Run server checks before importing.';
    if (scopedIdConflictCount > 0)
      return `Resolve ${scopedIdConflictCount} ruleset_id conflict${scopedIdConflictCount === 1 ? '' : 's'} — use "Clear conflicting IDs" in Server Checks.`;
    if (phase === 'importing' || phase === 'preflighting') return 'Please wait…';
    if (refreshingChecks) return 'Refreshing the server checks after the import…';
    return null;
  }, [rows.length, scopedErrorCount, isAuthenticated, preflight, preflightStale, scopedIdConflictCount, phase, refreshingChecks]);

  // ---- File loading ----
  const resetForNewFile = useCallback(() => {
    setPreflight(null);
    setOutcome(null);
    setTraceWrite(null);
    setAcceptedIds(new Map());
    setRetryScope(null);
    setEditedRows(new Set());
    setPage(0);
    setOnlyIssueRows(false);
    setGlobalError(null);
    setNotice(null);
    setFocusTarget(null);
    lastErrorJumpRef.current = -1;
  }, []);

  // A file and pasted text take the same path; pasted text is named
  // "Pasted text" wherever the file name would show.
  const handleCsvText = useCallback((raw: string, name: string) => {
    try {
      const text = stripBom(raw);
      const parsed = parseCsv(text);
      resetForNewFile();
      setFileName(name);
      if (parsed.length === 0) {
        setHeaderMap(null);
        setRows([]);
        setFileIssues([{ ruleId: 'F-01', row: -1, col: null, severity: 'error', source: 'client', message: 'File is empty or has no data rows.' }]);
        setPhase('empty');
        setActiveStep('upload');
        return;
      }
      const map = mapHeader(parsed[0]);
      setHeaderMap(map);
      if (!map.ok) {
        setRows([]);
        setFileIssues(map.issues);
        setPhase('empty');
        setActiveStep('upload');
        return;
      }
      const loaded = loadRows(parsed, map, parsed[0].length);
      setRows(loaded.rows);
      setFileIssues([...map.issues, ...loaded.issues]);
      if (loaded.rows.length > 0) {
        setPhase('editing');
        setActiveStep('review');
      } else {
        setPhase('empty');
        setActiveStep('upload');
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Failed to read the file.');
    }
  }, [resetForNewFile]);

  const handleFile = useCallback(async (file: File) => {
    try {
      handleCsvText(await file.text(), file.name);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Failed to read the file.');
    }
  }, [handleCsvText]);

  const handleStartOver = () => {
    resetForNewFile();
    setFileName(null);
    setHeaderMap(null);
    setRows([]);
    setFileIssues([]);
    setPhase('empty');
    setActiveStep('upload');
  };

  // ---- Editing ----
  const handleCellChange = useCallback((row: number, col: number, value: string) => {
    setRows((prev) => prev.map((r, i) => (i === row ? r.map((cell, c) => (c === col ? value : cell)) : r)));
    setEditedRows((prev) => {
      if (prev.has(row)) return prev;
      const next = new Set(prev);
      next.add(row);
      return next;
    });
  }, []);

  const handleAutoFix = () => {
    const result = autoFixNormalizable(rows);
    if (result.fixed > 0) {
      setRows(result.rows);
      setNotice(`Normalized formatting on ${result.fixed} row${result.fixed === 1 ? '' : 's'}.`);
    } else {
      setNotice('Nothing to normalize.');
    }
  };

  const handleAddTrace = () => {
    const result = addTraceRows(rows);
    if (result.added === 0) {
      setNotice('Every rule set has the trace entry rule already.');
      return;
    }
    setRows(result.rows);
    // Rows moved, so marks by row number no longer point at the same rows.
    setEditedRows(new Set());
    setFocusTarget(null);
    lastErrorJumpRef.current = -1;
    setNotice(
      `Added the trace entry rule to ${result.added} rule set${result.added === 1 ? '' : 's'}` +
        `${result.already > 0 ? ` (${result.already} had it)` : ''}. The trace actions of the other rules are added after the import.`,
    );
  };

  /** Rows still carrying a ruleset_id or rule_id from the environment they were exported from. */
  const rowsWithIds = useMemo(
    () =>
      rows.reduce(
        (n, row) => (row[COL.RULESET_ID].trim() !== '' || row[COL.RULE_ID].trim() !== '' ? n + 1 : n),
        0
      ),
    [rows]
  );

  /**
   * Blank both id columns across the file. A CSV exported from one environment carries
   * that environment's ids; elsewhere they match nothing, so the service tries to CREATE
   * a rule set whose name + folder already exists and rejects the import with a 400.
   * Without ids the import matches by name + folder and updates in place.
   */
  const handleClearAllIds = () => {
    const affected = new Set<number>();
    rows.forEach((row, i) => {
      if (row[COL.RULESET_ID].trim() !== '' || row[COL.RULE_ID].trim() !== '') affected.add(i);
    });
    if (affected.size === 0) {
      setNotice('No ids to clear.');
      return;
    }
    setRows((prev) =>
      prev.map((row, i) =>
        affected.has(i)
          ? row.map((cell, c) => (c === COL.RULESET_ID || c === COL.RULE_ID ? '' : cell))
          : row
      )
    );
    setEditedRows((prev) => new Set([...prev, ...affected]));
    setNotice(`Cleared ids on ${affected.size} row${affected.size === 1 ? '' : 's'}.`);
  };

  /**
   * Clear ruleset_id/rule_id on all rows of conflicted rule sets so the
   * import matches the existing rule set by name + folder and updates it.
   */
  const handleClearConflictIds = () => {
    const affected = new Set<number>();
    idConflicts.forEach((group) => group.rowIndexes.forEach((r) => affected.add(r)));
    if (affected.size === 0) return;
    setRows((prev) =>
      prev.map((row, i) =>
        affected.has(i)
          ? row.map((cell, c) => (c === COL.RULESET_ID || c === COL.RULE_ID ? '' : cell))
          : row
      )
    );
    setEditedRows((prev) => new Set([...prev, ...affected]));
    setNotice(`Cleared ids on ${affected.size} row${affected.size === 1 ? '' : 's'}.`);
  };

  const handleJumpToNextError = () => {
    if (errorRows.length === 0) return;
    const next = errorRows.find((r) => r > lastErrorJumpRef.current) ?? errorRows[0];
    lastErrorJumpRef.current = next;
    const positionSource = onlyIssueRows ? filteredRowIndexes : rows.map((_, i) => i);
    const position = positionSource.indexOf(next);
    if (position >= 0) setPage(Math.floor(position / ROWS_PER_PAGE));
    // First error cell of the row (row-level issues have col null → row scroll only)
    const firstErrorCol = allIssues
      .filter((i) => i.row === next && i.severity === 'error' && i.col !== null)
      .reduce<number | null>((min, i) => (min === null || (i.col as number) < min ? (i.col as number) : min), null);
    setFocusTarget((prev) => ({ row: next, col: firstErrorCol, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  // Scroll to the focused cell AFTER the (possibly new) page has rendered —
  // a timeout-based scroll races the re-render and can fire on the old page.
  // The cell also receives keyboard focus so the user can type the fix.
  useEffect(() => {
    if (focusTarget === null) return;
    const cellEl =
      focusTarget.col !== null
        ? document.getElementById(`rules-import-cell-${focusTarget.row}-${focusTarget.col}`)
        : null;
    if (cellEl) {
      cellEl.scrollIntoView({ block: 'center', inline: 'center', behavior: scrollBehavior() });
      if (cellEl instanceof HTMLInputElement) {
        cellEl.focus({ preventScroll: true });
        cellEl.select();
      } else if (cellEl instanceof HTMLSelectElement) {
        cellEl.focus({ preventScroll: true });
      }
    } else {
      document
        .getElementById(`rules-import-row-${focusTarget.row}`)
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    }
  }, [focusTarget]);

  // ---- Downloads ----
  const baseName = (fileName ?? 'rules').replace(/\.csv$/i, '');
  const handleDownloadCorrected = () => {
    downloadTextFile(serializeCsv([[...RULE_CSV_COLUMNS], ...rows]), `${baseName}-corrected.csv`);
  };
  const handleDownloadRejected = () => {
    if (!outcome) return;
    const rejectedRows = outcome.rejectedRowIndexes.map((r) => rows[r]).filter(Boolean);
    downloadTextFile(serializeCsv([[...RULE_CSV_COLUMNS], ...rejectedRows]), `${baseName}-rejected.csv`);
  };
  const handleDownloadResponse = () => {
    if (!outcome) return;
    downloadTextFile(outcome.rawResponse, `${baseName}-import-response.txt`, 'text/plain;charset=utf-8;');
  };
  const handleDownloadTemplate = () => {
    downloadTextFile(`${HEADER_LINE}\r\n`, 'rule-set-template.csv');
  };

  // ---- Server pre-flight ----
  const handleRunPreflight = async () => {
    setPhase('preflighting');
    setGlobalError(null);
    try {
      const state = await runPreflight(groups, groupSignature);
      setPreflight(state);
      setPhase('ready');
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Server checks failed.');
      setPhase('editing');
    }
  };

  /** "Continue to server checks" also kicks the checks off when they're needed. */
  const handleContinueToChecks = () => {
    setActiveStep('checks');
    if (isAuthenticated && (preflight === null || preflightStale) && phase !== 'preflighting') {
      handleRunPreflight();
    }
  };

  // ---- Import ----
  const confirmEntries = useMemo((): ConfirmEntry[] => {
    return scopeGroups.map((group) => {
      const result = preflight?.results.find((r) => r.key === group.key);
      return {
        name: group.name,
        folderPath: group.folderPath,
        action: result?.action ?? 'unknown',
        existingRevision: result?.existingRevision,
      };
    });
  }, [scopeGroups, preflight]);

  /**
   * Accepted rule sets now exist on the server (or have a new revision), so
   * the CREATE/UPDATE labels and revisions of the checks that ran before the
   * import are out of date — a second full import would otherwise skip the
   * update acknowledgement. Re-run the checks; they also yield the id and new
   * revision behind each "Open in SAS Intelligent Decisioning" link. If the
   * refresh fails the old checks are dropped, so the next import asks for a
   * fresh run instead of trusting them.
   */
  const refreshChecksAfterImport = async () => {
    setRefreshingChecks(true);
    try {
      setPreflight(await runPreflight(groups, groupSignature));
    } catch {
      setPreflight(null);
    } finally {
      setRefreshingChecks(false);
    }
  };

  /** The rule set an accepted group became: the ID the import returned, else the one of that name in its folder. */
  const importedRuleSetId = async (group: RuleSetGroup, ids: Map<string, string>): Promise<string> => {
    const returned = ids.get(group.key);
    if (returned) return returned;
    const folder = group.folderPath ? await getFolderByPath(group.folderPath) : null;
    const matches = await findRuleSets(group.name, folder ? `/folders/folders/${folder.id}` : undefined);
    if (matches.length !== 1) {
      throw new Error(matches.length === 0 ? 'The imported rule set could not be found.' : 'More than one rule set has this name, so the imported one is not known.');
    }
    return matches[0].id;
  };

  /** Rules Import "Add trace actions", second half: the rule set ID in the entry rule and the trace action in every rule. */
  const writeImportedTraces = async (targets: RuleSetGroup[], ids: Map<string, string>) => {
    const lines: TraceWriteLine[] = [];
    setTraceWrite({ running: true, current: null, lines: [] });
    for (const group of targets) {
      setTraceWrite({ running: true, current: group.name, lines: [...lines] });
      try {
        const id = await importedRuleSetId(group, ids);
        const done = await traceImportedRuleSet(id, group.name, (i, total) =>
          setTraceWrite({ running: true, current: `${group.name}: rule ${i + 1} of ${total}`, lines: [...lines] }),
        );
        lines.push({
          name: group.name,
          text: `trace action added to ${done.traced} rule${done.traced === 1 ? '' : 's'}${done.unchanged > 0 ? `, ${done.unchanged} had it` : ''}`,
        });
      } catch (err) {
        lines.push({ name: group.name, text: err instanceof Error ? err.message : 'The trace actions could not be written.', error: true });
      }
    }
    setTraceWrite({ running: false, current: null, lines });
  };

  const handleConfirmImport = async () => {
    setPhase('importing');
    setGlobalError(null);
    const scope = retryScope;
    const sentRows = scope === null ? rows : scope.map((r) => rows[r]).filter(Boolean);
    const csv = serializeCsv([[...RULE_CSV_COLUMNS], ...sentRows]);
    try {
      const { raw, contentType, status } = await postRulesCsv(csv);
      const result = interpretImportResponse(raw, contentType, rows, scope, status);
      setOutcome(result);
      setAcceptedIds(acceptedRuleSetIds(raw, contentType));
      setRetryScope(result.rejectedRowIndexes.length > 0 ? result.rejectedRowIndexes : null);
      setEditedRows(new Set());
      setPhase('imported');
      if (result.acceptedKeys.length > 0) void refreshChecksAfterImport();
      const ids = acceptedRuleSetIds(raw, contentType);
      const toTrace = groups.filter((g) => result.acceptedKeys.includes(g.key) && hasTraceEntry(rows, g.rowIndexes));
      if (toTrace.length > 0) void writeImportedTraces(toTrace, ids);
      else setTraceWrite(null);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Import failed.');
      setPhase('ready');
    }
  };

  /**
   * Link target per accepted rule set: the id the service returned, else the
   * id the refreshed checks found by name + folder; the revision comes from
   * the refreshed checks. Checks older than the import are never used.
   */
  const importedLinks = useMemo((): Map<string, ImportedRuleSetLink> => {
    const links = new Map<string, ImportedRuleSetLink>();
    if (outcome === null) return links;
    const fresh = preflight !== null && !preflightStale && preflight.timestamp >= outcome.timestamp
      ? preflight
      : null;
    outcome.acceptedKeys.forEach((key) => {
      const result = fresh?.results.find((r) => r.key === key);
      const returnedId = acceptedIds.get(key);
      const foundId = result?.action === 'update' ? result.existingRuleSetId : undefined;
      const id = returnedId ?? foundId;
      const sameSet = id !== undefined && foundId !== undefined && id.toLowerCase() === foundId.toLowerCase();
      links.set(key, {
        id,
        revision: sameSet ? result?.existingRevision : undefined,
        // Several sets share the name and the service returned no id: say so.
        ambiguity: returnedId === undefined ? result?.checkError : undefined,
      });
    });
    return links;
  }, [outcome, preflight, preflightStale, acceptedIds]);

  const hasRows = rows.length > 0;
  const importing = phase === 'importing';
  const preflighting = phase === 'preflighting';
  const preflightFresh = preflight !== null && !preflightStale;
  let preflightNote = '';
  if (preflight && preflightFresh && !preflighting) {
    const countOf = (action: string) => preflight.results.filter((r) => r.action === action).length;
    const unchecked = countOf('unknown');
    preflightNote =
      `Server checks finished: ${countOf('create')} to create, ${countOf('update')} to update` +
      `${unchecked > 0 ? `, ${unchecked} could not be checked` : ''}.`;
  }
  const totalRules = groups.reduce((sum, g) => sum + g.ruleCount, 0);

  return (
    <div className="rules-import">
      <PageHeader
        title="Business Rules Import"
        subtitle="Upload a SAS Intelligent Decisioning rule-set CSV, validate and fix it, then import it into SAS Viya."
        actions={
          <Button variant="secondary" size="small" onClick={handleDownloadTemplate}>
            Download template
          </Button>
        }
      />

      <StepNav
        label="Import steps"
        active={activeStep}
        onSelect={(id) => setActiveStep(id as WizardStep)}
        steps={[
          { id: 'upload', label: '1. Upload' },
          {
            id: 'review',
            label: `2. Review & Fix${hasRows ? ` (${rows.length})` : ''}`,
            disabled: !hasRows,
          },
          { id: 'checks', label: '3. Server Checks', disabled: !hasRows },
          { id: 'import', label: '4. Import', disabled: !hasRows },
        ]}
      />

      {globalError && (
        <Alert variant="error" dismissible onClose={() => setGlobalError(null)}>
          {globalError}
        </Alert>
      )}

      {/* 1 · Upload */}
      {activeStep === 'upload' && (
        <div className="rules-import__panel">
          <FileIntake
            accept=".csv"
            prompt="Drag and drop your CSV file here, or"
            acceptHint="Accepts .csv files only"
            onFile={handleFile}
            defaultMode={intakeMode}
            onModeChange={setIntakeMode}
            paste={{
              value: pastedCsv,
              onChange: setPastedCsv,
              label: 'Rule set CSV',
              placeholder: 'Paste the rule set CSV here, header row first...',
            }}
          />
          {/* A file is read as soon as it is picked; pasted text when asked. */}
          {intakeMode === 'paste' && <div className="rules-import__panel-actions">
            <Button
              variant="primary"
              onClick={() => handleCsvText(pastedCsv, 'Pasted text')}
              disabled={!pastedCsv.trim()}
            >
              Validate &amp; Continue
            </Button>
          </div>}
          {fileName && (
            <div className="rules-import__file-summary">
              <strong>{fileName}</strong>
              {hasRows && (
                <span>
                  {' — '}{rows.length} row{rows.length === 1 ? '' : 's'}, {groups.length} rule set
                  {groups.length === 1 ? '' : 's'}, {totalRules} rule{totalRules === 1 ? '' : 's'}
                </span>
              )}
              {headerMap?.hasReasonColumn && (
                <span className="rules-import__file-note"> (rejection-reason column detected and ignored)</span>
              )}
            </div>
          )}
          {fileLevelIssues.length > 0 && (
            <div className="rules-import__file-issues">
              {fileLevelIssues.map((issue, i) => (
                <Alert key={`${issue.ruleId}-${i}`} variant={issue.severity}>
                  {issue.message}
                </Alert>
              ))}
            </div>
          )}
          {hasRows && (
            <div className="rules-import__panel-actions">
              <Button variant="tertiary" size="small" onClick={handleStartOver}>
                Start over
              </Button>
              <Button variant="primary" size="small" onClick={() => setActiveStep('review')}>
                Review &amp; fix rows
              </Button>
            </div>
          )}
        </div>
      )}

      {/* 2 · Review & Fix */}
      {activeStep === 'review' && hasRows && (
        <div className="rules-import__panel">
          <div className="rules-import__panel-header">
            <div className="rules-import__panel-header-left">
              <Badge variant={counts.errors > 0 ? 'error' : 'success'}>
                {counts.errors} error{counts.errors === 1 ? '' : 's'}
              </Badge>
              <Badge variant={counts.warnings > 0 ? 'warning' : 'default'}>
                {counts.warnings} warning{counts.warnings === 1 ? '' : 's'}
              </Badge>
              <Badge variant="info">{counts.infos} info</Badge>
              <label className="rules-import__filter-toggle">
                <input
                  type="checkbox"
                  checked={onlyIssueRows}
                  onChange={(e) => {
                    setOnlyIssueRows(e.target.checked);
                    setPage(0);
                  }}
                />
                <span>Only rows with issues</span>
              </label>
              {errorRows.length > 0 && (
                <Button variant="tertiary" size="small" onClick={handleJumpToNextError}>
                  Next error →
                </Button>
              )}
              <span role="status" className="rules-import__notice">{notice}</span>
            </div>
            <div className="rules-import__panel-header-right">
              <Button
                variant="tertiary"
                size="small"
                onClick={handleClearAllIds}
                disabled={rowsWithIds === 0}
                title={
                  rowsWithIds === 0
                    ? 'The ruleset_id and rule_id columns are already empty.'
                    : 'Blank ruleset_id and rule_id so the import matches rule sets by name and folder. Required when the CSV was exported from another environment.'
                }
              >
                Clear ID columns{rowsWithIds > 0 ? ` (${rowsWithIds})` : ''}
              </Button>
              <Button variant="tertiary" size="small" onClick={handleAutoFix}>
                Auto-fix formatting
              </Button>
              <Button
                variant="tertiary"
                size="small"
                onClick={handleAddTrace}
                disabled={retryScope !== null}
                title={
                  retryScope !== null
                    ? 'Not while only the rejected rule sets are to be imported again.'
                    : 'Put the decision trace entry rule first in every rule set. After the import the app adds the trace action to every other rule.'
                }
              >
                Add trace actions
              </Button>
              <Button variant="secondary" size="small" onClick={handleDownloadCorrected}>
                Download corrected CSV
              </Button>
              <Button variant="primary" size="small" onClick={handleContinueToChecks}>
                Continue to server checks
              </Button>
            </div>
          </div>

          <RulesGrid
            rows={rows}
            issuesByRow={issuesByRow}
            visibleRowIndexes={visibleRowIndexes}
            onCellChange={handleCellChange}
            highlightRowIndexes={scopeSet ?? undefined}
            focusRowIndex={focusTarget?.row ?? null}
          />

          {pageCount > 1 && (
            <div className="rules-import__pager">
              <Button
                variant="tertiary"
                size="small"
                onClick={() => setPage(Math.max(0, currentPage - 1))}
                disabled={currentPage === 0}
              >
                ← Previous
              </Button>
              <span>
                Page {currentPage + 1} of {pageCount} ({filteredRowIndexes.length} rows)
              </span>
              <Button
                variant="tertiary"
                size="small"
                onClick={() => setPage(Math.min(pageCount - 1, currentPage + 1))}
                disabled={currentPage >= pageCount - 1}
              >
                Next →
              </Button>
            </div>
          )}
        </div>
      )}

      {/* 3 · Server Checks */}
      {activeStep === 'checks' && hasRows && (
        <div className="rules-import__panel">
          <span className="sr-only" role="status">{preflightNote}</span>
          <div className="rules-import__panel-header">
            <div className="rules-import__panel-header-left">
              <span className="rules-import__count">
                Checks whether each rule set already exists (import updates it) and whether its target folder exists
                (missing folders are created automatically).
              </span>
            </div>
            <div className="rules-import__panel-header-right">
              <Button variant="secondary" size="small" onClick={() => setActiveStep('review')}>
                Back to review
              </Button>
              <Button
                variant={preflightFresh ? 'secondary' : 'primary'}
                size="small"
                onClick={handleRunPreflight}
                loading={preflighting}
                disabled={!isAuthenticated || importing}
                title={!isAuthenticated ? 'Log in to run server checks' : undefined}
              >
                {preflightFresh ? 'Run checks again' : 'Run server checks'}
              </Button>
              <Button
                variant="primary"
                size="small"
                onClick={() => setActiveStep('import')}
                disabled={!preflightFresh}
                title={!preflightFresh ? 'Run the server checks first' : undefined}
              >
                Continue to import
              </Button>
            </div>
          </div>

          {!isAuthenticated && (
            <Alert variant="info">Log in to check which rule sets and folders already exist on the server.</Alert>
          )}
          {preflightStale && (
            <Alert variant="warning">Rule set names or folder paths changed since the last check — run the server checks again.</Alert>
          )}
          {idConflicts.length > 0 && (
            <Alert variant="error" title={`ruleset_id conflict in ${idConflicts.length} rule set${idConflicts.length === 1 ? '' : 's'}`}>
              <p className="rules-import__conflict-text">
                The file carries ruleset_id values from a different environment than the rule set{idConflicts.length === 1 ? '' : 's'} already
                in the target folder ({idConflicts.map((g) => g.name).join(', ')}). The service rejects such imports.
                Clearing the ids makes the import match by name and folder and update the existing rule set{idConflicts.length === 1 ? '' : 's'}.
              </p>
              <Button variant="secondary" size="small" onClick={handleClearConflictIds}>
                Clear conflicting IDs
              </Button>
            </Alert>
          )}
          {preflight && !preflightStale && (
            <div className="sas-table__wrapper">
              <table className="sas-table sas-table--compact">
                <thead className="sas-table__head">
                  <tr>
                    <th scope="col" className="sas-table__th">Rule set</th>
                    <th scope="col" className="sas-table__th">Folder</th>
                    <th scope="col" className="sas-table__th">Folder exists</th>
                    <th scope="col" className="sas-table__th">Action</th>
                    <th scope="col" className="sas-table__th">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {preflight.results.map((result) => (
                    <tr key={result.key} className="sas-table__row">
                      <td className="sas-table__td">{result.name}</td>
                      <td className="sas-table__td rules-import__preflight-folder">{result.folderPath}</td>
                      <td className="sas-table__td">
                        {result.folderExists === null ? '?' : result.folderExists ? 'yes' : 'no (will be created)'}
                      </td>
                      <td className="sas-table__td">
                        <Badge
                          variant={result.action === 'create' ? 'success' : result.action === 'update' ? 'warning' : 'default'}
                          size="small"
                        >
                          {result.action.toUpperCase()}
                        </Badge>
                      </td>
                      <td className="sas-table__td rules-import__preflight-details">
                        {result.action === 'update' && result.existingRevision && `current revision ${result.existingRevision}`}
                        {result.checkError && ` ${result.checkError}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 4 · Import */}
      {activeStep === 'import' && hasRows && (
        <div className="rules-import__panel">
          <div className="rules-import__panel-header">
            <div className="rules-import__panel-header-left">
              <span className="rules-import__scope-line">
                Will send <strong>{scopeLabel}</strong>
                {retryScope !== null && (
                  <>
                    {' — '}
                    <button className="rules-import__link-button" onClick={() => setRetryScope(null)} type="button">
                      import everything instead
                    </button>
                  </>
                )}
              </span>
            </div>
            <div className="rules-import__panel-header-right">
              <Button variant="secondary" size="small" onClick={() => setActiveStep('checks')}>
                Back to server checks
              </Button>
              <Button
                variant="primary"
                size="small"
                onClick={() => setPhase('confirming')}
                loading={importing}
                disabled={importBlockedReason !== null}
                title={importBlockedReason ?? undefined}
              >
                Import…
              </Button>
            </div>
          </div>

          {importBlockedReason && <p className="rules-import__blocked-hint">{importBlockedReason}</p>}

          {traceWrite && (
            <section className="rules-import__trace" aria-labelledby="rules-import-trace-title">
              <h2 id="rules-import-trace-title" className="rules-import__trace-title">Trace actions</h2>
              <p role="status" className="rules-import__trace-status">
                {traceWrite.running
                  ? `Adding trace actions${traceWrite.current ? `: ${traceWrite.current}` : ''}…`
                  : traceWrite.lines.some((l) => l.error)
                    ? 'Some trace actions could not be written; the rule sets were imported without them.'
                    : 'Trace actions written. Each rule writes its row from trace level 1; use Add tracing on the decision to trace its branches and stamp the version.'}
              </p>
              {traceWrite.lines.length > 0 && (
                <ul className="rules-import__trace-list">
                  {traceWrite.lines.map((l) => (
                    <li key={l.name} className={l.error ? 'rules-import__trace-error' : undefined}>
                      <strong>{l.name}</strong>: {l.text}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {outcome && (
            <ImportResultPanel
              outcome={outcome}
              groups={groups}
              editedRows={editedRows}
              links={importedLinks}
              resolvingLinks={refreshingChecks}
              onRetryRejected={() => setPhase('confirming')}
              onDownloadRejected={handleDownloadRejected}
              onDownloadResponse={handleDownloadResponse}
              retryDisabledReason={importBlockedReason}
            />
          )}
        </div>
      )}

      {phase === 'confirming' && (
        <ImportConfirmDialog
          entries={confirmEntries}
          scopeLabel={scopeLabel}
          traceCount={scopeGroups.filter((g) => hasTraceEntry(rows, g.rowIndexes)).length}
          onConfirm={handleConfirmImport}
          onCancel={() => setPhase(preflightFresh ? 'ready' : 'editing')}
        />
      )}
    </div>
  );
};

export default RulesImportPage;
