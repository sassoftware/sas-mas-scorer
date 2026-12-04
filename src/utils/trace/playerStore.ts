// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Traced runs and batches handed from the Execute page to the flow page.
// Kept in memory and, when small enough, in sessionStorage (this browser tab
// only, dropped when it closes), so a reload still finds them. Nothing here
// is sent anywhere; logging out or switching connection clears it.

import { getSasViyaUrl } from '../../config';
import { registerViewCache } from '../viewCaches';

export interface TraceRun {
  key: string;
  /** The decision revision the module was published from. */
  sourceURI: string;
  decisionId: string;
  moduleName: string;
  /** When the run finished, ms since the epoch. */
  at: number;
  /** The inputs sent, when known. */
  inputs: Record<string, unknown> | null;
  /** Every output of the run, the trace among them. */
  outputs: Array<{ name: string; value: unknown }>;
}

const PREFIX = 'mas-scorer:trace-run:';
const INDEX = `${PREFIX}index`;
/** Runs kept for the tab; older ones are dropped. */
const KEEP = 10;

const memory = new Map<string, TraceRun>();

const storageKey = (key: string): string => `${PREFIX}${getSasViyaUrl()}|${key}`;

function readIndex(): string[] {
  try {
    const raw = sessionStorage.getItem(INDEX);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Keep a run for the player and return the key that opens it. */
export function saveTraceRun(run: Omit<TraceRun, 'key'>): string {
  const key = `${run.at.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const full: TraceRun = { ...run, key };
  memory.set(key, full);
  try {
    sessionStorage.setItem(storageKey(key), JSON.stringify(full));
    const index = [...readIndex().filter((k) => k !== storageKey(key)), storageKey(key)];
    for (const old of index.splice(0, Math.max(0, index.length - KEEP))) sessionStorage.removeItem(old);
    sessionStorage.setItem(INDEX, JSON.stringify(index));
  } catch {
    /* full or blocked: the run is still in memory until a reload */
  }
  while (memory.size > KEEP) memory.delete(memory.keys().next().value as string);
  return key;
}

export function readTraceRun(key: string): TraceRun | null {
  const known = memory.get(key);
  if (known) return known;
  try {
    const raw = sessionStorage.getItem(storageKey(key));
    if (!raw) return null;
    const run = JSON.parse(raw) as TraceRun;
    return run && typeof run.sourceURI === 'string' && Array.isArray(run.outputs) ? run : null;
  } catch {
    return null;
  }
}

/** One scored record of a batch. */
export interface TraceBatchRecord {
  /** The row number shown in the batch results, from 1. */
  row: number;
  /** A name for the record, e.g. the scenario it came from. */
  label?: string;
  inputs: Record<string, unknown>;
  /** Null for a row that failed. */
  outputs: Array<{ name: string; value: unknown }> | null;
  error?: string | null;
}

export interface TraceBatch {
  key: string;
  sourceURI: string;
  decisionId: string;
  /** The module that scored the batch; for records read from a table, the table. */
  moduleName: string;
  /** Records read from a CAS table (Load traces from a table), not scored here. */
  fromTable?: boolean;
  /** The module and step that scored the batch, for saving records as scenarios. */
  moduleId?: string;
  stepId?: string;
  at: number;
  /** Where the records come from, e.g. "File upload, 500 rows". */
  source: string;
  records: TraceBatchRecord[];
}

const BATCH_PREFIX = 'mas-scorer:trace-batch:';
/** Batches larger than this (as JSON) stay in memory only: a reload loses them. */
const BATCH_STORE_MAX_CHARS = 3_000_000;
/** Batches kept in memory; each can be large. */
const KEEP_BATCHES = 3;
const batches = new Map<string, TraceBatch>();
const batchKey = (key: string): string => `${BATCH_PREFIX}${getSasViyaUrl()}|${key}`;

/** Keep a batch for the flow page and return the key that opens it. */
export function saveTraceBatch(batch: Omit<TraceBatch, 'key'>): string {
  const key = `b${batch.at.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const full: TraceBatch = { ...batch, key };
  batches.set(key, full);
  while (batches.size > KEEP_BATCHES) batches.delete(batches.keys().next().value as string);
  try {
    // Only the newest batch is stored; it replaces the one before.
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(BATCH_PREFIX)) sessionStorage.removeItem(k);
    }
    const json = JSON.stringify(full);
    if (json.length <= BATCH_STORE_MAX_CHARS) sessionStorage.setItem(batchKey(key), json);
  } catch {
    /* full or blocked: the batch is still in memory until a reload */
  }
  return key;
}

export function readTraceBatch(key: string): TraceBatch | null {
  const known = batches.get(key);
  if (known) return known;
  try {
    const raw = sessionStorage.getItem(batchKey(key));
    if (!raw) return null;
    const batch = JSON.parse(raw) as TraceBatch;
    if (!batch || typeof batch.sourceURI !== 'string' || !Array.isArray(batch.records)) return null;
    batches.set(key, batch);
    return batch;
  } catch {
    return null;
  }
}

function clearTraceRuns(): void {
  memory.clear();
  batches.clear();
  try {
    for (const k of readIndex()) sessionStorage.removeItem(k);
    sessionStorage.removeItem(INDEX);
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(BATCH_PREFIX)) sessionStorage.removeItem(k);
    }
  } catch {
    /* blocked: nothing was stored either */
  }
}

registerViewCache('trace-runs', clearTraceRuns);
