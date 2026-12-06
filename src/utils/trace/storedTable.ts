// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The stored form of scored records: a pair of CAS tables.
 *
 * <base>        one row per scored record: keys, outcome, path signature,
 *               the inputs under their own names, out_<output>, exp_<output>
 * <base>_TRACE  one row per trace row, joined to the records by _rec, with
 *               the flow step the replay placed it at
 *
 * Both are built here in the browser, after the record policy (masks, drop
 * rules) is applied, and leave as CSV. Nothing here talks to CAS.
 */

import { findTraceValue, isTraceHelperName, isTraceOutputName, parseTrace, type TraceRow } from './contract';
import { replayTrace, type FlowGraph, type ReplayResult } from './replay';
import {
  dropDecision,
  fnv1a,
  Hasher,
  maskOf,
  maskTraceRows,
  maskValue,
  policyMasks,
  type RecordPolicy,
} from './recordPolicy';

export type ColumnType = 'double' | 'varchar';

export interface StoredColumn {
  name: string;
  type: ColumnType;
}

export interface StoredTable {
  columns: StoredColumn[];
  rows: unknown[][];
}

export interface StoredRecordInput {
  /** Position in the batch, from 1. */
  row: number;
  inputs: Record<string, unknown>;
  /** Null for a call that failed. */
  outputs: Array<{ name: string; value: unknown }> | null;
  error?: string | null;
  expected?: Record<string, unknown>;
  runtimeMs?: number | null;
}

export interface StoreContext {
  /** One batch or one app session. */
  runId: string;
  /** ISO time the records were scored. */
  scoredAt: string;
  moduleName: string;
  decisionId: string;
  /** The decision revision that ran (from the module's sourceURI). */
  ver: string;
  /** Signature columns: the step's inputs and outputs with their types. */
  inputs: StoredColumn[];
  outputs: StoredColumn[];
  /** The flow the records ran on, for node names and the path signature; null leaves them empty. */
  graph: FlowGraph | null;
}

export interface StoredPair {
  records: StoredTable;
  trace: StoredTable;
  stats: {
    /** Records written, with or without their trace. */
    stored: number;
    /** Records written without their trace by a drop rule. */
    withoutTrace: number;
    /** Records not written by a drop rule. */
    dropped: number;
    /** Records whose trace did not parse: written without trace rows. */
    damaged: number;
    /** Variables (lower case) that a mask changed in at least one record. */
    masked: string[];
  };
}

/** Fixed columns of the records table, first in this order. */
export const RECORD_META: StoredColumn[] = [
  { name: '_rec', type: 'varchar' },
  { name: '_run', type: 'varchar' },
  { name: '_scored_at', type: 'varchar' },
  { name: '_module', type: 'varchar' },
  { name: '_decision', type: 'varchar' },
  { name: '_ver', type: 'varchar' },
  { name: '_status', type: 'varchar' },
  { name: '_runtime_ms', type: 'double' },
  { name: '_error', type: 'varchar' },
  { name: '_path', type: 'varchar' },
  { name: '_masked', type: 'varchar' },
];

export const TRACE_TABLE_COLUMNS: StoredColumn[] = [
  { name: '_rec', type: 'varchar' },
  { name: '_scored_at', type: 'varchar' },
  { name: 'seq', type: 'double' },
  { name: 'kind', type: 'varchar' },
  { name: 'id', type: 'varchar' },
  { name: 'ref', type: 'varchar' },
  { name: 'ver', type: 'varchar' },
  { name: 'num', type: 'double' },
  { name: 'chr', type: 'varchar' },
  { name: 'reason', type: 'varchar' },
  { name: 'node_id', type: 'varchar' },
  { name: 'node_name', type: 'varchar' },
  { name: 'asset_name', type: 'varchar' },
];

export const OUTPUT_PREFIX = 'out_';
export const EXPECTED_PREFIX = 'exp_';
export const TRACE_SUFFIX = '_TRACE';
export const SETTINGS_SUFFIX = '_SETTINGS';

/** A new run ID: time and a random part, short enough to read. */
export const newRunId = (now: number): string => `r${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The decision revision ID at the end of a sourceURI. */
export const revisionOfSource = (sourceURI: string): string => sourceURI.match(/\/revisions\/([^/?]+)/)?.[1] ?? '';

/** A DataGrid in the serialized form SAS Intelligent Decisioning reads from a table. */
export function serializeTrace(rows: readonly TraceRow[]): string {
  return JSON.stringify([
    {
      metadata: [
        { kind: 'string' },
        { id: 'string' },
        { ref: 'string' },
        { ver: 'string' },
        { num: 'decimal' },
        { chr: 'string' },
        { reason: 'string' },
      ],
    },
    { data: rows.map((r) => [r.kind, r.id, r.ref, r.ver, r.num, r.chr, r.reason]) },
  ]);
}

const cellOf = (value: unknown): unknown => {
  if (value === undefined) return null;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return value;
};

/**
 * The path signature: a short hash of the visible steps the record passed
 * (type and name) and the arm it took at each branch. Built from names, not
 * IDs, so the same path matches across decision revisions that keep their
 * names.
 */
export function pathSignature(replay: ReplayResult): string {
  const parts: string[] = [];
  for (const s of replay.steps) {
    if (s.marker || s.nodeType === 'start' || s.nodeType === 'end') continue;
    parts.push(`${s.nodeType}:${s.label}${s.branch ? `>${s.branch.edgeLabel}` : ''}`);
  }
  if (replay.status === 'stopped') parts.push(`stop:${replay.stop?.kind ?? ''}`);
  const text = parts.join('|');
  return `${fnv1a(text).toString(16).padStart(8, '0')}${fnv1a(`~${text}`).toString(16).padStart(8, '0')}`;
}

/** For each trace row (by grid index): the step the replay placed it at, and the asset name behind its id. */
function placeRows(replay: ReplayResult): Map<number, { nodeId: string; nodeName: string; asset: string }> {
  const placed = new Map<number, { nodeId: string; nodeName: string; asset: string }>();
  for (const s of replay.steps) {
    const at = (row: TraceRow | null | undefined, asset: string) => {
      if (row) placed.set(row.index, { nodeId: s.stepId ?? s.nodeId, nodeName: s.label, asset });
    };
    at(s.decisionRow, s.label);
    if (s.ruleset) {
      at(s.ruleset.row, s.label);
      for (const r of s.ruleset.rules) at(r, r.id);
    }
    if (s.branch && !s.branch.inferred) at(s.branch.row, s.label);
    for (const v of s.values) at(v, v.id);
    for (const p of s.points) at(p, p.id);
  }
  return placed;
}

/**
 * Build both tables from scored records under a policy. Hashing is async;
 * everything else is plain. Values the policy masks are masked in the
 * inputs, the outputs, the trace rows and the serialized trace alike.
 */
export async function buildStoredPair(
  records: readonly StoredRecordInput[],
  context: StoreContext,
  policy: RecordPolicy,
): Promise<StoredPair> {
  const hasher = new Hasher(policy.salt);
  const masking = policyMasks(policy);

  const inputCols = context.inputs.filter((c) => maskOf(policy, c.name).kind !== 'omit');
  // Trace helpers are working variables: left out. The trace itself is kept.
  const outputCols = context.outputs.filter(
    (c) => !isTraceHelperName(c.name) && (isTraceOutputName(c.name) || maskOf(policy, c.name).kind !== 'omit'),
  );
  const expectedNames = new Set<string>();
  for (const r of records) for (const k of Object.keys(r.expected ?? {})) expectedNames.add(k);
  const expectedCols = context.outputs.filter((c) => expectedNames.has(c.name) && maskOf(policy, c.name).kind !== 'omit');

  const hashedType = (c: StoredColumn): ColumnType => (maskOf(policy, c.name).kind === 'hash' ? 'varchar' : c.type);
  const recordColumns: StoredColumn[] = [
    ...RECORD_META,
    ...inputCols.map((c) => ({ name: c.name, type: hashedType(c) })),
    ...outputCols.map((c) => ({ name: `${OUTPUT_PREFIX}${c.name}`, type: isTraceOutputName(c.name) ? 'varchar' as const : hashedType(c) })),
    ...expectedCols.map((c) => ({ name: `${EXPECTED_PREFIX}${c.name}`, type: hashedType(c) })),
  ];

  const recordRows: unknown[][] = [];
  const traceRows: unknown[][] = [];
  const maskedAll = new Set<string>();
  let withoutTrace = 0;
  let dropped = 0;
  let damaged = 0;

  for (const rec of records) {
    const key = `${context.runId}-${rec.row}`;
    const failed = rec.outputs === null;
    const action = dropDecision(policy, { key, failed, inputs: rec.inputs });
    if (action === 'drop') {
      dropped++;
      continue;
    }
    const keepTrace = action === 'keep';
    if (!keepTrace) withoutTrace++;
    const changed = new Set<string>();

    const lookup = (values: Record<string, unknown> | undefined, name: string): unknown => {
      if (!values) return undefined;
      if (name in values) return values[name];
      const k = Object.keys(values).find((x) => x.toLowerCase() === name.toLowerCase());
      return k === undefined ? undefined : values[k];
    };
    const masked = async (name: string, value: unknown): Promise<unknown> => {
      const m = await maskValue(value, maskOf(policy, name), hasher);
      if (m.changed) changed.add(name.toLowerCase());
      return m.value;
    };

    // The trace: parsed, masked, replayed.
    const outputs = new Map((rec.outputs ?? []).map((o) => [o.name.toLowerCase(), o.value]));
    const grid = rec.outputs ? findTraceValue(rec.outputs) : null;
    let rows: TraceRow[] | null = null;
    if (grid) {
      const parsed = parseTrace(grid);
      if (parsed.rows.length === 0 && parsed.problems.length > 0) damaged++;
      else rows = parsed.rows;
    }
    if (rows && masking) {
      const m = await maskTraceRows(rows, policy, hasher);
      rows = m.rows;
      m.changed.forEach((c) => changed.add(c));
    }
    const replay = rows && keepTrace && context.graph ? replayTrace(context.graph, rows) : null;

    const inputCells: unknown[] = [];
    for (const c of inputCols) inputCells.push(cellOf(await masked(c.name, lookup(rec.inputs, c.name))));
    const outputCells: unknown[] = [];
    for (const c of outputCols) {
      if (isTraceOutputName(c.name)) {
        // The trace goes in serialized: the masked rows when anything is masked, else as returned.
        outputCells.push(!keepTrace || !grid ? null : masking && rows ? serializeTrace(rows) : JSON.stringify(grid));
      } else {
        outputCells.push(cellOf(await masked(c.name, outputs.get(c.name.toLowerCase()))));
      }
    }
    const expectedCells: unknown[] = [];
    for (const c of expectedCols) expectedCells.push(cellOf(await masked(c.name, lookup(rec.expected, c.name))));

    changed.forEach((c) => maskedAll.add(c));
    recordRows.push([
      key,
      context.runId,
      context.scoredAt,
      context.moduleName,
      context.decisionId,
      context.ver,
      failed ? 'failed' : 'ok',
      typeof rec.runtimeMs === 'number' && Number.isFinite(rec.runtimeMs) ? rec.runtimeMs : null,
      rec.error ?? null,
      replay ? pathSignature(replay) : null,
      changed.size > 0 ? [...changed].sort().join(' ') : null,
      ...inputCells,
      ...outputCells,
      ...expectedCells,
    ]);

    if (rows && keepTrace) {
      const placed = replay ? placeRows(replay) : new Map();
      rows.forEach((r, seq) => {
        const at = placed.get(r.index);
        traceRows.push([
          key,
          context.scoredAt,
          seq + 1,
          r.kind,
          r.id,
          r.ref,
          r.ver,
          r.num,
          r.chr,
          r.reason,
          at?.nodeId ?? null,
          at?.nodeName ?? null,
          at?.asset ?? (r.kind === 'rule' || r.kind === 'value' || r.kind === 'point' ? r.id : null),
        ]);
      });
    }
  }

  return {
    records: { columns: recordColumns, rows: recordRows },
    trace: { columns: TRACE_TABLE_COLUMNS, rows: traceRows },
    stats: { stored: recordRows.length, withoutTrace, dropped, damaged, masked: [...maskedAll].sort() },
  };
}

// --- CSV ---

/** A CSV cell: text quoted with inner quotes doubled, numbers plain, missing as empty. Line breaks become spaces. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `"${String(value).replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
}

/** A value for a numeric column: numbers as they are, booleans as 1/0, numeric text read as a number, anything else missing. */
const numberCell = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

export function tableCsv(table: StoredTable): string {
  const lines = [table.columns.map((c) => c.name).join(',')];
  for (const row of table.rows) {
    lines.push(row.map((v, i) => csvCell(table.columns[i]?.type === 'double' ? numberCell(v) : v)).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/** The column types to load the CSV with (table.upload importOptions.vars). */
export const importVars = (table: StoredTable): Array<{ name: string; type: ColumnType }> =>
  table.columns.map((c) => ({ name: c.name, type: c.type }));

/** Signature types as stored column types: numbers as double, everything else (text, DataGrid, dates) as varchar. */
export const columnTypeOf = (signatureType: string | undefined): ColumnType =>
  /^(decimal|integer|int|double|number|numeric|bigint|float)$/i.test(signatureType ?? '') ? 'double' : 'varchar';
