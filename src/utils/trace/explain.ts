// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Words for a replayed trace: which rule sets ran, which rules fired and why,
 * which way each branch went. Everything said here comes from a trace row or
 * from SAS Intelligent Decisioning metadata; nothing is worked out from the
 * decision's logic.
 */

import type { BusinessRule, RuleSetBundle } from '../../api/rulesets';
import type { TraceRow } from './contract';
import type { ReplayResult, ReplayRuleSet, ReplayStep, ReplayStop } from './replay';

export interface RuleFiring {
  row: TraceRow;
  /** The rule of that name in the revision that ran; null when the revision has no rule of that name. */
  rule: BusinessRule | null;
}

/** Match rule rows to rules by name, in the rule set revision that wrote them. */
export function resolveFirings(rs: ReplayRuleSet, bundle: RuleSetBundle | undefined): RuleFiring[] {
  const byName = new Map<string, BusinessRule>();
  for (const r of bundle?.rules ?? []) byName.set(r.name.toLowerCase(), r);
  return rs.rules.map((row) => ({ row, rule: byName.get(row.id.toLowerCase()) ?? null }));
}

/**
 * How a version stamp compares with the version the decision revision pins.
 * - match: the stamped version is the pinned one;
 * - differs: another version ran, or the stamp is stale (copied from an older version);
 * - unstamped: the row carries no version;
 * - unpinned: the decision does not name a version to compare with.
 */
export type VersionCheck = 'match' | 'differs' | 'unstamped' | 'unpinned';

export function checkVersion(stamped: string | null, pinned: string | null | undefined): VersionCheck {
  if (!stamped) return 'unstamped';
  if (!pinned) return 'unpinned';
  return stamped.toLowerCase() === pinned.toLowerCase() ? 'match' : 'differs';
}

/** A reason with the figure or text it refers to. */
export function reasonText(row: TraceRow): string | null {
  const value = row.num !== null ? String(row.num) : row.chr;
  if (row.reason && value !== null) return `${row.reason} (${value})`;
  return row.reason ?? null;
}

/** The value a value row carries, as shown: a number, a quoted text, or "missing". */
export function rowValueText(row: TraceRow): string {
  return row.num !== null ? String(row.num) : row.chr !== null ? `'${row.chr}'` : 'missing';
}

/** A value row as "name = value". */
export function valueText(row: TraceRow): string {
  return `${row.id} = ${rowValueText(row)}`;
}

export function stopText(stop: ReplayStop): string {
  switch (stop.kind) {
    case 'unmarkedBranch':
      return `The trace has no branch row for "${stop.label}", so the path after it is not known. Traces at the Rules level write no branch rows; at a higher level this branch has no marker.`;
    case 'unknownCase':
      return `The branch row names "${stop.ref}", which this branch does not have. The trace may come from another version of the decision.`;
    case 'parallel':
      return 'A parallel process runs its branches in an order the trace does not pin down, so the path is not drawn past it.';
    case 'noEdge':
      return 'The walk reached a node it cannot leave by one way.';
    case 'loop':
      return 'The walk went round in a loop and was stopped.';
    case 'leftoverRows':
      return `The flow ended with ${stop.count} trace row${stop.count === 1 ? '' : 's'} not placed, from row ${stop.firstIndex + 1}. The trace may come from another version of the decision.`;
  }
}

export interface ExplainLine {
  nodeId: string;
  tone: 'info' | 'warn';
  text: string;
}

/** Key for the revision bundles a trace needs: `<rule set ID>:<revision ID>`. */
export const revisionKey = (ruleSetId: string, ver: string): string => `${ruleSetId.toLowerCase()}:${ver.toLowerCase()}`;

/**
 * One line per step that tells something: rule sets with the rules that
 * fired, branches with the case taken, values, and how the walk ended.
 * Marker nodes are left out.
 */
export function explainReplay(result: ReplayResult, bundles: ReadonlyMap<string, RuleSetBundle>): ExplainLine[] {
  const lines: ExplainLine[] = [];
  const say = (step: ReplayStep, text: string, tone: ExplainLine['tone'] = 'info') =>
    lines.push({ nodeId: step.nodeId, tone, text });

  for (const step of result.steps) {
    if (step.marker) continue;
    if (step.ruleset) {
      const rs = step.ruleset;
      if (!rs.row) {
        say(step, `${step.label}: no trace rows. It is not instrumented, or the trace level leaves it out.`);
      } else {
        if (checkVersion(rs.ver, rs.pinned) === 'differs') {
          say(step, `${step.label}: the trace names version ${rs.ver}, but the decision uses ${rs.pinned}. Another version ran, or the trace actions were copied from an older version.`, 'warn');
        }
        const bundle = rs.ver ? bundles.get(revisionKey(rs.id, rs.ver)) : undefined;
        const firings = resolveFirings(rs, bundle);
        if (firings.length === 0) say(step, `${step.label}: no rule fired.`);
        for (const f of firings) {
          const why = reasonText(f.row);
          const missing = bundle && !f.rule ? ' (no rule of this name in the version that ran)' : '';
          say(step, `${step.label}: rule ${f.row.id} fired${why ? ` — ${why}` : ''}${missing}.`, missing ? 'warn' : 'info');
        }
      }
    }
    if (step.branch) {
      // The arm without a marker writes no row: say it is read from the row that is missing.
      const read = step.branch.inferred ? ' (read from the trace: the other arms write a row, and none came)' : '';
      if (/^default$/i.test(step.branch.row.ref ?? '')) say(step, `No case matched, so the default branch ran${read}.`);
      else say(step, `${step.label}: ${step.branch.edgeLabel}${read}.`);
    }
    for (const v of step.values) say(step, valueText(v));
    for (const p of step.points) say(step, `${step.label}: ${p.id}${reasonText(p) ? ` — ${reasonText(p)}` : ''}.`);
  }
  if (result.stop) {
    const last = result.steps[result.steps.length - 1];
    lines.push({ nodeId: last?.nodeId ?? '', tone: 'warn', text: stopText(result.stop) });
  }
  return lines;
}
