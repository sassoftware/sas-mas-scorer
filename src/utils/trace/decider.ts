// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Which fired rule set an output: read from the rule set metadata (the
 * terms a rule's actions assign) and the rule rows of the trace. Nothing is
 * evaluated. A rule whose action is free code (a complex action) is not
 * known to assign anything; such outcomes are reported as not known.
 */

import type { BusinessRule, RuleSetBundle } from '../../api/rulesets';
import type { TraceRow } from './contract';
import type { RecordVisit } from './aggregate';

const same = (a: string | undefined, b: string): boolean => !!a && a.toLowerCase() === b.toLowerCase();

/** The rule has an action that assigns `variable` (an assignment, lookup or list action naming it). */
export function ruleWrites(rule: BusinessRule, variable: string): boolean {
  return (rule.actions ?? []).some(
    (a) => a.type !== 'complex' && (same(a.term?.name, variable) || (a.terms ?? []).some((t) => same(t.name, variable))),
  );
}

/**
 * The constant an assignment action of the rule gives `variable`, as text
 * (quotes removed), or null when it assigns an expression or nothing.
 */
export function assignedConstant(rule: BusinessRule, variable: string): string | null {
  for (const a of rule.actions ?? []) {
    if (a.type !== 'assignment' || !same(a.term?.name, variable)) continue;
    const e = (a.expression ?? '').trim();
    const quoted = /^(['"])(.*)\1$/s.exec(e);
    if (quoted) return quoted[2];
    if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(e)) return String(Number(e));
    return null;
  }
  return null;
}

export interface Firing {
  /** Position of the visit in the record's visits. */
  visit: number;
  nodeId: string;
  ruleSetId: string;
  row: TraceRow;
  rule: BusinessRule;
}

/** A rule set's rules by lower-case name, from its bundle. */
export type RuleLookup = (ruleSetId: string, ruleName: string) => BusinessRule | null;

export function ruleLookup(bundles: ReadonlyMap<string, RuleSetBundle>): RuleLookup {
  const byName = new Map<string, Map<string, BusinessRule>>();
  for (const [id, b] of bundles) {
    byName.set(id.toLowerCase(), new Map(b.rules.map((r) => [r.name.toLowerCase(), r])));
  }
  return (ruleSetId, ruleName) => byName.get(ruleSetId.toLowerCase())?.get(ruleName.toLowerCase()) ?? null;
}

/** A rule's position in its rule set's bundle; rules not found sort last. */
export function ruleIndexLookup(bundles: ReadonlyMap<string, RuleSetBundle>): (ruleSetId: string, rule: string) => number {
  const index = new Map<string, number>();
  for (const [id, b] of bundles) b.rules.forEach((r, i) => index.set(`${id.toLowerCase()}|${r.name.toLowerCase()}`, i));
  return (ruleSetId, rule) => index.get(`${ruleSetId.toLowerCase()}|${rule.toLowerCase()}`) ?? Number.MAX_SAFE_INTEGER;
}

/** Every fired rule that assigns `variable`, in firing order. */
export function writersOf(visits: readonly RecordVisit[], variable: string, lookup: RuleLookup): Firing[] {
  const out: Firing[] = [];
  visits.forEach((v, i) => {
    if (!v.ruleSetId) return;
    for (const row of v.rules) {
      const rule = lookup(v.ruleSetId, row.id);
      if (rule && ruleWrites(rule, variable)) out.push({ visit: i, nodeId: v.nodeId, ruleSetId: v.ruleSetId, row, rule });
    }
  });
  return out;
}

/**
 * The rule that decided `variable`: the last fired rule that assigns it.
 * Null when no fired rule is known to assign it (a code file, a model, a
 * complex action or an untraced rule set may have set it).
 */
export function deciderOf(visits: readonly RecordVisit[], variable: string, lookup: RuleLookup): Firing | null {
  const writers = writersOf(visits, variable, lookup);
  return writers.length > 0 ? writers[writers.length - 1] : null;
}

/** The words for a firing: its reason when the trace gave one, else the rule's name. */
export const firingLabel = (f: { row: TraceRow }): string => f.row.reason?.trim() || f.row.id;
