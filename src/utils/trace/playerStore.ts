// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Traced runs handed from the Execute page to the flow player. Kept in
// memory and in sessionStorage (this browser tab only, dropped when it
// closes), so a reload of the player still finds its run. Nothing here is
// sent anywhere; logging out or switching connection clears it.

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

function clearTraceRuns(): void {
  memory.clear();
  try {
    for (const k of readIndex()) sessionStorage.removeItem(k);
    sessionStorage.removeItem(INDEX);
  } catch {
    /* blocked: nothing was stored either */
  }
}

registerViewCache('trace-runs', clearTraceRuns);
