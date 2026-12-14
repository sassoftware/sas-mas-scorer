// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A UI app's run log in the stored records format: each run is written to
 * the records pair (traceStore.ts) as a batch of one, under the rules kept
 * beside the table. The rules and the decision flow are read once per app
 * session and reused for every run.
 */

import { readPolicy, writeStoredPair, type PairTarget } from './traceStore';
import { defaultPolicy, retentionCutoff, type RecordPolicy } from '../utils/trace/recordPolicy';
import { buildStoredPair, revisionOfSource, type StoredColumn } from '../utils/trace/storedTable';
import { loadTraceFlow } from '../utils/trace/loadTrace';
import type { FlowGraph } from '../utils/trace/replay';

const policies = new Map<string, Promise<RecordPolicy>>();
const graphs = new Map<string, Promise<FlowGraph | null>>();

const targetKey = (t: PairTarget): string => `${t.server ?? ''}|${t.caslib}|${t.base}`.toLowerCase();

function policyFor(target: PairTarget): Promise<RecordPolicy> {
  const key = targetKey(target);
  let known = policies.get(key);
  if (!known) {
    known = readPolicy(target).then((p) => p ?? defaultPolicy());
    // A failed read is tried again on the next run.
    known.catch(() => policies.delete(key));
    policies.set(key, known);
  }
  return known;
}

function graphFor(sourceURI: string | null): Promise<FlowGraph | null> {
  if (!sourceURI) return Promise.resolve(null);
  let known = graphs.get(sourceURI);
  if (!known) {
    known = loadTraceFlow(sourceURI).then((f) => f.graph).catch(() => null);
    graphs.set(sourceURI, known);
  }
  return known;
}

export interface AppRun {
  /** Position of the run in the app session, from 1. */
  row: number;
  inputs: Record<string, unknown>;
  outputs: Array<{ name: string; value: unknown }> | null;
  error?: string;
  latencyMs: number;
}

export interface AppRunContext {
  /** One per app session. */
  runId: string;
  moduleName: string;
  /** The decision revision behind the module; null for models and SCR endpoints. */
  sourceURI: string | null;
  inputs: StoredColumn[];
  outputs: StoredColumn[];
}

export async function appendRunToPair(target: PairTarget, run: AppRun, context: AppRunContext): Promise<void> {
  const [policy, graph] = await Promise.all([policyFor(target), graphFor(context.sourceURI)]);
  const now = Date.now();
  const pair = await buildStoredPair(
    [{ row: run.row, inputs: run.inputs, outputs: run.outputs, error: run.error ?? null, runtimeMs: run.latencyMs }],
    {
      runId: context.runId,
      scoredAt: new Date(now).toISOString(),
      moduleName: context.moduleName,
      decisionId: context.sourceURI?.match(/^\/decisions\/flows\/([^/]+)/)?.[1] ?? '',
      ver: context.sourceURI ? revisionOfSource(context.sourceURI) : '',
      inputs: context.inputs,
      outputs: context.outputs,
      graph,
    },
    policy,
  );
  if (pair.records.rows.length === 0) return; // a drop rule left nothing to write
  await writeStoredPair(target, pair, policy, { cutoff: retentionCutoff(policy, now), save: false });
}
