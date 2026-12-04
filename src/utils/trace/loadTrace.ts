// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Loads what a trace is replayed against: the decision revision that ran
 * (the module's sourceURI names it), its sub-decisions, and the rule set
 * revisions the trace rows name. Every read goes through the session request
 * cache; locked revisions are kept for the session.
 */

import { getDecisionRevision } from '../../api/decisions';
import { getRuleSetRevisionBundle, type RuleSetBundle } from '../../api/rulesets';
import type { RequestOptions } from '../../api/requestCache';
import { convertFlowToGraph } from '../../flow/sidToReactFlow';
import type { DecisionFlow } from '../../types/sid';
import { collectSubDecisionUris } from '../classify';
import { revisionKey } from './explain';
import type { FlowGraph, ReplayResult } from './replay';

/** Nesting levels of sub-decisions; the diagram expands the same depth. */
const MAX_SUB_DECISION_DEPTH = 3;

export interface TraceFlow {
  /** The decision revision that ran. */
  flow: DecisionFlow;
  graph: FlowGraph;
  /** The sub-decisions read, by URI, for drawing the same graph. */
  subDecisions: Map<string, DecisionFlow>;
  /** Sub-decision URIs that could not be read; their nodes are not expanded. */
  unavailable: string[];
}

/** The decision revision that ran, its sub-decisions, and the graph the diagram draws for it. */
export async function loadTraceFlow(sourceURI: string, options?: RequestOptions): Promise<TraceFlow> {
  const flow = await getDecisionRevision(sourceURI, options);
  const subDecisions = new Map<string, DecisionFlow>();
  const unavailable: string[] = [];

  let frontier: DecisionFlow[] = [flow];
  for (let depth = 0; depth < MAX_SUB_DECISION_DEPTH && frontier.length > 0; depth++) {
    const uris = [...new Set(frontier.flatMap((f) => collectSubDecisionUris(f.flow?.steps ?? [])))].filter(
      (u) => !subDecisions.has(u) && !unavailable.includes(u),
    );
    const results = await Promise.allSettled(uris.map((u) => getDecisionRevision(u, options)));
    frontier = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        subDecisions.set(uris[i], r.value);
        frontier.push(r.value);
      } else {
        unavailable.push(uris[i]);
      }
    });
  }

  const { nodes, edges } = convertFlowToGraph(flow, subDecisions, new Map(), new Map(), new Set(unavailable));
  return { flow, graph: { nodes, edges }, subDecisions, unavailable };
}

/**
 * The rule set revisions a replay names, keyed by revisionKey. A revision
 * that cannot be read is left out; the explanation then names rules without
 * checking them against the rule set.
 */
export async function loadRuleSetRevisions(
  result: ReplayResult,
  options?: RequestOptions,
): Promise<Map<string, RuleSetBundle>> {
  const wanted = new Map<string, { id: string; ver: string }>();
  for (const step of result.steps) {
    const rs = step.ruleset;
    if (rs?.ver) wanted.set(revisionKey(rs.id, rs.ver), { id: rs.id, ver: rs.ver });
  }
  const keys = [...wanted.keys()];
  const results = await Promise.allSettled(
    keys.map((k) => getRuleSetRevisionBundle(wanted.get(k)!.id, wanted.get(k)!.ver, options)),
  );
  const bundles = new Map<string, RuleSetBundle>();
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') bundles.set(keys[i], r.value);
  });
  return bundles;
}
