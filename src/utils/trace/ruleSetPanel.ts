// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What the rule set panel of the paths shows, worked out from the trace and
 * the rule set's metadata only: the rules as chains, and per rule how many
 * of the rows that reached a rule set step it fired for there.
 */

import type { BusinessRule } from '../../api/rulesets';
import type { RuleView } from '../ruleSetView';
import { isTraceOnlyRule } from './generator';
import type { TraceAggregate } from './aggregate';

/** A rule as listed: its view, and the OR rules under it, which fire as it. */
export interface ListedRule {
  view: RuleView;
  ors: RuleView[];
}

/**
 * The rules in the order they are run, as chains: a chain starts at each IF;
 * ELSE IF and ELSE continue it; an OR rule goes under the rule above it.
 * Rules that only write trace rows are left out. `views` and `rules` are the
 * same rules, in the same order.
 */
export function ruleChains(views: readonly RuleView[], rules: readonly BusinessRule[]): ListedRule[][] {
  const out: ListedRule[][] = [];
  views.forEach((r, i) => {
    if (rules[i] && isTraceOnlyRule(rules[i])) return;
    const kw = r.keyword.toUpperCase();
    const last = out[out.length - 1];
    if (kw === 'OR' && last && last.length > 0) last[last.length - 1].ors.push(r);
    else if ((kw === 'ELSE IF' || kw === 'ELSE') && last) last.push({ view: r, ors: [] });
    else out.push([{ view: r, ors: [] }]);
  });
  return out;
}

export interface NodeRuleCounts {
  /** Rows whose path passed the step. */
  reached: number;
  /** Of them, the rows whose trace has the rule set's row there. */
  traced: number;
  /** Of those, the rows for which no rule fired there. */
  noneFired: number;
  /** Per rule name (lower case): the rows it fired for at this step. */
  fired: Map<string, number[]>;
}

/** The rows at one rule set step of a batch, and the rules that fired for them there. */
export function nodeRuleCounts(aggregate: TraceAggregate, nodeId: string): NodeRuleCounts {
  const reached = aggregate.nodeRecords.get(nodeId) ?? [];
  let traced = 0;
  let noneFired = 0;
  const fired = new Map<string, number[]>();
  for (const r of reached) {
    const visits = (aggregate.visitsOf[r] ?? []).filter((v) => v.nodeId === nodeId);
    if (!visits.some((v) => v.ruleSetTraced)) continue;
    traced++;
    const names = new Set(visits.flatMap((v) => v.rules.map((x) => x.id.toLowerCase())));
    if (names.size === 0) noneFired++;
    for (const n of names) {
      const list = fired.get(n);
      if (list) list.push(r);
      else fired.set(n, [r]);
    }
  }
  return { reached: reached.length, traced, noneFired, fired };
}
