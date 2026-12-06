// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Rule coverage across a set of traced records (a batch, or the runs of a
 * test suite): which rules of each rule set version fired at least once and
 * which arms of each branch were taken. "Never fired" and "not taken" mean
 * untested by these records, not unreachable.
 */

import { getSasViyaUrl } from '../../config';
import { registerViewCache } from '../viewCaches';
import { ruleFireKey, type TraceAggregate } from './aggregate';
import { isMarkerNode, traceNodeLabel, type FlowGraph } from './replay';

export interface RuleSetCoverageSource {
  nodeId: string;
  ruleSetId: string;
  label: string;
  /** Rule names in the version the decision uses; null when they could not be read. */
  rules: string[] | null;
}

export interface RuleSetCoverage extends RuleSetCoverageSource {
  fired: string[];
  never: string[];
}

export interface BranchCoverage {
  nodeId: string;
  label: string;
  /** Records that reached the branch. */
  reached: number;
  /**
   * False when its arms cannot be counted: records reached it but the trace
   * has no branch row for it, or no record reached it while some paths stop
   * early (so it may have been reached after the trace ends).
   */
  traced: boolean;
  arms: Array<{ edgeId: string; label: string; records: number }>;
}

export interface CoverageReport {
  records: number;
  ruleSets: RuleSetCoverage[];
  branches: BranchCoverage[];
  rulesFired: number;
  rulesTotal: number;
  armsTaken: number;
  /** Arms of the branches the trace covers. */
  armsTotal: number;
  /** Branches whose arms are not counted (see BranchCoverage.traced). */
  untracedBranches: number;
}

const BRANCHING = new Set(['condition', 'cond_expr', 'abtest']);

export function coverageReport(graph: FlowGraph, agg: TraceAggregate, ruleSets: readonly RuleSetCoverageSource[]): CoverageReport {
  const sets = ruleSets.map((rs) => {
    const fired = rs.rules?.filter((r) => agg.ruleFires.has(ruleFireKey(rs.ruleSetId, r))) ?? [];
    const never = rs.rules?.filter((r) => !agg.ruleFires.has(ruleFireKey(rs.ruleSetId, r))) ?? [];
    return { ...rs, fired, never };
  });

  const labelOf = new Map(graph.nodes.map((n) => [n.id, traceNodeLabel(n.data)]));
  // A walk that stops leaves what came after it unknown, not untaken.
  const someStop = agg.paths.some((p) => p.status === 'stopped');
  const branches: BranchCoverage[] = graph.nodes
    .filter((n) => BRANCHING.has(n.data.nodeType) && !isMarkerNode(n.data))
    .map((n) => {
      const out = graph.edges.filter((e) => e.source === n.id);
      const arms = out.map((e) => ({
        edgeId: e.id,
        label: e.label ? String(e.label) : (labelOf.get(e.target) ?? e.target),
        records: agg.edgeRecords.get(e.id)?.length ?? 0,
      }));
      const reached = agg.nodeRecords.get(n.id)?.length ?? 0;
      const traced = reached > 0 ? arms.some((a) => a.records > 0) : !someStop;
      return { nodeId: n.id, label: traceNodeLabel(n.data), reached, traced, arms };
    })
    .filter((b) => b.arms.length > 1);

  const counted = branches.filter((b) => b.traced);
  return {
    records: agg.traced,
    ruleSets: sets,
    branches,
    rulesFired: sets.reduce((s, c) => s + c.fired.length, 0),
    rulesTotal: sets.reduce((s, c) => s + (c.rules?.length ?? 0), 0),
    armsTaken: counted.reduce((s, b) => s + b.arms.filter((a) => a.records > 0).length, 0),
    armsTotal: counted.reduce((s, b) => s + b.arms.length, 0),
    untracedBranches: branches.filter((b) => !b.traced).length,
  };
}

/** Whole per cent, rounded down so 99.6% never reads as 100%. */
export const percent = (part: number, whole: number): number => (whole > 0 ? Math.floor((part / whole) * 100) : 0);

/** Passes when rules fired and arms taken both reach the mark (a figure with nothing to count passes). */
export function passes(report: Pick<CoverageReport, 'rulesFired' | 'rulesTotal' | 'armsTaken' | 'armsTotal'>, mark: number): boolean {
  const ok = (part: number, whole: number) => whole === 0 || (part / whole) * 100 >= mark;
  return ok(report.rulesFired, report.rulesTotal) && ok(report.armsTaken, report.armsTotal);
}

/* ---- Kept per decision, for the Test Coverage page ---- */

/** The figures of the latest traced records shown for a decision. */
export interface CoverageSummary {
  rulesFired: number;
  rulesTotal: number;
  armsTaken: number;
  armsTotal: number;
  records: number;
  /** Where the records came from, e.g. "the uploaded file, 40 rows". */
  source: string;
  /** The decision revision they ran on, e.g. "3.1". */
  revision: string;
  at: number;
}

const SUMMARY_PREFIX = 'mas-scorer:rule-coverage:';
const MARK_PREFIX = 'mas-scorer:coverage-mark:';
const key = (prefix: string, decisionId: string) => `${prefix}${getSasViyaUrl()}|${decisionId.toLowerCase()}`;

/** Remember a decision's latest coverage figures in this browser tab. */
export function saveCoverageSummary(decisionId: string, summary: CoverageSummary): void {
  try {
    sessionStorage.setItem(key(SUMMARY_PREFIX, decisionId), JSON.stringify(summary));
  } catch {
    /* full or blocked: the page shows no figure */
  }
}

export function readCoverageSummary(decisionId: string): CoverageSummary | null {
  try {
    const raw = sessionStorage.getItem(key(SUMMARY_PREFIX, decisionId));
    const s = raw ? (JSON.parse(raw) as CoverageSummary) : null;
    return s && typeof s.rulesTotal === 'number' ? s : null;
  } catch {
    return null;
  }
}

/** The pass mark set for a decision, in per cent; null when none is set. Kept across sessions. */
export function readPassMark(decisionId: string): number | null {
  try {
    const raw = localStorage.getItem(key(MARK_PREFIX, decisionId));
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
  } catch {
    return null;
  }
}

export function writePassMark(decisionId: string, mark: number | null): void {
  try {
    if (mark === null) localStorage.removeItem(key(MARK_PREFIX, decisionId));
    else localStorage.setItem(key(MARK_PREFIX, decisionId), String(mark));
  } catch {
    /* blocked: the mark lasts until the page is left */
  }
}

registerViewCache('rule-coverage', () => {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(SUMMARY_PREFIX)) sessionStorage.removeItem(k);
    }
  } catch {
    /* blocked: nothing was stored either */
  }
});

/* ---- Exports ---- */

const csvCell = (v: string | number): string => {
  const s = String(v);
  // A leading =, +, - or @ would be read as a formula by spreadsheet programs.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function coverageCsv(report: CoverageReport): string {
  const rows: Array<Array<string | number>> = [['Kind', 'Node', 'Name', 'Records', 'Status']];
  for (const rs of report.ruleSets) {
    if (!rs.rules) rows.push(['rule set', rs.label, '', '', 'rules could not be read']);
    for (const r of rs.rules ?? []) {
      const n = rs.fired.includes(r) ? 'fired' : 'never fired';
      rows.push(['rule', rs.label, r, '', n]);
    }
  }
  for (const b of report.branches) {
    for (const a of b.arms) rows.push(['arm', b.label, a.label, b.traced ? a.records : '', b.traced ? (a.records > 0 ? 'taken' : 'not taken') : 'branch not traced']);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}

const mdCell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function coverageMarkdown(report: CoverageReport, title: string, mark: number | null): string {
  const lines = [
    `## Rule coverage: ${mdCell(title)}`,
    '',
    `- Records: ${report.records.toLocaleString()}`,
    `- Rules fired: ${report.rulesFired} of ${report.rulesTotal} (${percent(report.rulesFired, report.rulesTotal)}%)`,
    `- Branch arms taken: ${report.armsTaken} of ${report.armsTotal} (${percent(report.armsTaken, report.armsTotal)}%)`,
  ];
  if (report.untracedBranches > 0) lines.push(`- Branches not counted (no branch row in the trace, or after where the trace stops): ${report.untracedBranches}`);
  if (mark !== null) lines.push(`- Pass mark ${mark}%: **${passes(report, mark) ? 'pass' : 'fail'}**`);
  lines.push('', 'Never fired and not taken mean untested by these records, not unreachable.', '');
  lines.push('| Rule set | Rule | Fired |', '|---|---|---|');
  for (const rs of report.ruleSets) {
    if (!rs.rules) lines.push(`| ${mdCell(rs.label)} | (rules could not be read) | |`);
    for (const r of rs.rules ?? []) lines.push(`| ${mdCell(rs.label)} | ${mdCell(r)} | ${rs.fired.includes(r) ? 'yes' : 'never'} |`);
  }
  if (report.branches.length > 0) {
    lines.push('', '| Branch | Arm | Records |', '|---|---|---|');
    for (const b of report.branches) {
      for (const a of b.arms) lines.push(`| ${mdCell(b.label)} | ${mdCell(a.label)} | ${b.traced ? a.records : 'not traced'} |`);
    }
  }
  return lines.join('\n') + '\n';
}
