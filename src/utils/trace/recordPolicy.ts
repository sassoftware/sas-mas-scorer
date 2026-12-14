// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The rules a stored records table applies before anything is written:
 * masks per variable, drop rules per record, and how long rows are kept.
 *
 * Everything here runs in the browser, on the values the scorer holds; the
 * table only ever receives what is left after the rules. The policy is kept
 * beside the table (<base>_SETTINGS), so every writer applies the same one.
 */

import type { TraceRow } from './contract';

export type MaskRule =
  /** Stored as it is. */
  | { kind: 'keep' }
  /** A number rounded down to a multiple of `width` (700 with width 50 for 712). Numbers only. */
  | { kind: 'band'; width: number }
  /** Replaced by a salted SHA-256 hash (16 hex characters): equal values stay equal, the value is not stored. */
  | { kind: 'hash' }
  /** Not stored: the column is left out, and value rows of the variable keep no value. */
  | { kind: 'omit' };

export type DropAction = 'noTrace' | 'drop';

export type DropRule =
  /** A call that failed. */
  | { when: 'failed'; action: DropAction }
  /** A record whose input `column` is set (not empty, 0, false or N): a test record. */
  | { when: 'flag'; column: string; action: DropAction }
  /** Records outside a one-in-`every` sample (picked by record key, so the same record always falls the same way). */
  | { when: 'sample'; every: number; action: DropAction };

export interface RecordPolicy {
  version: 1;
  /** Mask rules by variable name, in lower case. Variables with no rule are kept. */
  masks: Record<string, MaskRule>;
  /** Reasons can carry values; 'omit' stores the trace rows without them. */
  reasons: 'keep' | 'omit';
  drop: DropRule[];
  /** Rows older than this many days are removed whenever the scorer writes; null keeps them. */
  keepDays: number | null;
  /** Salt for hash masks, made once per table, so hashes match across writers of that table. */
  salt: string;
}

export const newSalt = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

export const defaultPolicy = (): RecordPolicy => ({
  version: 1,
  masks: {},
  reasons: 'keep',
  drop: [],
  keepDays: null,
  salt: newSalt(),
});

/** A policy read back from a settings table, or null when it is not one this version understands. */
export function parsePolicy(json: string): RecordPolicy | null {
  try {
    const p = JSON.parse(json) as Partial<RecordPolicy>;
    if (!p || p.version !== 1 || typeof p.masks !== 'object' || !Array.isArray(p.drop) || typeof p.salt !== 'string') return null;
    const masks: Record<string, MaskRule> = {};
    for (const [k, v] of Object.entries(p.masks ?? {})) {
      if (v?.kind === 'keep' || v?.kind === 'hash' || v?.kind === 'omit') masks[k.toLowerCase()] = { kind: v.kind };
      else if (v?.kind === 'band' && typeof v.width === 'number' && v.width > 0) masks[k.toLowerCase()] = { kind: 'band', width: v.width };
    }
    const drop = p.drop.filter(
      (d): d is DropRule =>
        !!d &&
        (d.action === 'noTrace' || d.action === 'drop') &&
        (d.when === 'failed' ||
          (d.when === 'flag' && typeof d.column === 'string' && d.column !== '') ||
          (d.when === 'sample' && typeof d.every === 'number' && d.every >= 2)),
    );
    return {
      version: 1,
      masks,
      reasons: p.reasons === 'omit' ? 'omit' : 'keep',
      drop,
      keepDays: typeof p.keepDays === 'number' && p.keepDays > 0 ? Math.floor(p.keepDays) : null,
      salt: p.salt,
    };
  } catch {
    return null;
  }
}

export const maskOf = (policy: RecordPolicy, name: string): MaskRule => policy.masks[name.toLowerCase()] ?? { kind: 'keep' };

/** True when any rule changes what is stored. */
export const policyMasks = (policy: RecordPolicy): boolean =>
  policy.reasons === 'omit' || Object.values(policy.masks).some((m) => m.kind !== 'keep');

// --- Hashing ---

const encoder = new TextEncoder();

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Hashes values with the policy's salt. Equal values give equal hashes
 * (so a hashed customer ID still joins), and each value is hashed once.
 */
export class Hasher {
  private readonly cache = new Map<string, Promise<string>>();
  constructor(private readonly salt: string) {}
  hash(value: string): Promise<string> {
    let known = this.cache.get(value);
    if (!known) {
      known = sha256Hex(`${this.salt}\u0000${value}`).then((h) => h.slice(0, 16));
      this.cache.set(value, known);
    }
    return known;
  }
}

/** The text a value is hashed as: numbers in their shortest form, everything else as JSON or text. */
const hashText = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : JSON.stringify(value);

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === '';

/**
 * One value under a mask rule. Returns `changed: false` when the value was
 * stored as it was (keep, or nothing to mask), and `omit: true` when it is
 * not stored at all.
 */
export async function maskValue(
  value: unknown,
  rule: MaskRule,
  hasher: Hasher,
): Promise<{ value: unknown; changed: boolean; omit: boolean }> {
  switch (rule.kind) {
    case 'keep':
      return { value, changed: false, omit: false };
    case 'omit':
      return { value: null, changed: !isEmpty(value), omit: true };
    case 'band': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return { value, changed: false, omit: false };
      const banded = Math.floor(value / rule.width) * rule.width;
      return { value: banded, changed: banded !== value, omit: false };
    }
    case 'hash':
      if (isEmpty(value)) return { value, changed: false, omit: false };
      return { value: await hasher.hash(hashText(value)), changed: true, omit: false };
  }
}

/**
 * Trace rows under the policy: value rows of a masked variable get the
 * masked value (a hash goes into chr, as text), and reasons are removed
 * when the policy says so. Rows are never removed, so the path still
 * replays. Returns the names of the variables whose values changed.
 */
export async function maskTraceRows(
  rows: readonly TraceRow[],
  policy: RecordPolicy,
  hasher: Hasher,
): Promise<{ rows: TraceRow[]; changed: Set<string> }> {
  const changed = new Set<string>();
  const out: TraceRow[] = [];
  for (const row of rows) {
    let next = row;
    if (row.kind === 'value') {
      const rule = maskOf(policy, row.id);
      if (rule.kind !== 'keep') {
        const value = row.num !== null ? row.num : row.chr;
        const m = await maskValue(value, rule, hasher);
        if (m.changed) {
          changed.add(row.id.toLowerCase());
          next =
            m.omit || m.value === null
              ? { ...row, num: null, chr: null }
              : typeof m.value === 'number'
                ? { ...row, num: m.value, chr: null }
                : { ...row, num: null, chr: String(m.value) };
        }
      }
    }
    // A rule's reason and its figure (num/chr) can quote any value, masked or not.
    if (policy.reasons === 'omit' && next.kind !== 'value' && (next.reason !== null || next.num !== null || next.chr !== null)) {
      next = { ...next, reason: null, num: null, chr: null };
      changed.add('reason');
    }
    out.push(next);
  }
  return { rows: out, changed };
}

// --- Drop rules ---

/** A small stable hash of a text, 0 to 2^32-1 (FNV-1a), for sampling. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const flagSet = (value: unknown): boolean => {
  if (isEmpty(value)) return false;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'boolean') return value;
  return !/^(0|false|n|no)$/i.test(String(value).trim());
};

export interface DropInput {
  key: string;
  failed: boolean;
  inputs: Record<string, unknown>;
}

/**
 * What the drop rules do with one record: 'keep' stores it with its trace,
 * 'noTrace' without, 'drop' not at all. The strongest action of the rules
 * that match wins.
 */
export function dropDecision(policy: RecordPolicy, record: DropInput): 'keep' | DropAction {
  let result: 'keep' | DropAction = 'keep';
  for (const rule of policy.drop) {
    let match = false;
    if (rule.when === 'failed') match = record.failed;
    else if (rule.when === 'flag') {
      const key = Object.keys(record.inputs).find((k) => k.toLowerCase() === rule.column.toLowerCase());
      match = key !== undefined && flagSet(record.inputs[key]);
    } else if (rule.when === 'sample') match = fnv1a(record.key) % rule.every !== 0;
    if (!match) continue;
    if (rule.action === 'drop') return 'drop';
    result = 'noTrace';
  }
  return result;
}

// --- Retention ---

/** The oldest scored-at time kept, as the ISO text the table stores, or null when rows are kept for ever. */
export function retentionCutoff(policy: RecordPolicy, now: number): string | null {
  if (!policy.keepDays) return null;
  return new Date(now - policy.keepDays * 86_400_000).toISOString();
}
