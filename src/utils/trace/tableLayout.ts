// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Reading traces from a CAS table: which column holds the trace, which the
 * record key, the time, the inputs and the outputs. Four layouts are known
 * and mapped without questions; any other table is mapped by hand.
 *
 * - pair:   the scorer's own records table (_rec, out_decisionTrace, _ver)
 * - upload: batch results sent with "Upload to CAS" (Row, Input_x, Output_x)
 * - runlog: a UI app's run log (inputs and outputs as JSON text)
 * - other:  a team's own table, or a SAS Intelligent Decisioning test output
 *
 * A trace cell is the serialized DataGrid. A cell that does not parse is
 * counted as damaged and the record is skipped, never half-read.
 */

import { isDatagrid } from '../datagrid';
import { findTraceValue, isTraceOutputName, parseTrace, TRACE_OUTPUT } from './contract';
import type { TraceBatchRecord } from './playerStore';
import { EXPECTED_PREFIX, OUTPUT_PREFIX, RECORD_META } from './storedTable';

export type TableLayout = 'pair' | 'upload' | 'runlog' | 'other';

export interface TableColumn {
  name: string;
  type: 'double' | 'varchar';
}

export interface ColumnMapping {
  /** The column with the trace: a serialized DataGrid, or (outputsJson) the JSON of all outputs. */
  trace: string;
  outputsJson: boolean;
  /** The inputs as one JSON column (run log), else null. */
  inputsJson: string | null;
  key: string | null;
  time: string | null;
  /** The decision per record (_decision), when the table has it. */
  decision: string | null;
  /** The decision revision per record (_ver), when the table has it. */
  ver: string | null;
  /** The path signature (_path), when the table has it. */
  path: string | null;
  inputs: Array<{ column: string; name: string }>;
  outputs: Array<{ column: string; name: string }>;
}

const find = (columns: readonly TableColumn[], name: string): TableColumn | undefined =>
  columns.find((c) => c.name.toLowerCase() === name.toLowerCase());

const META = new Set(RECORD_META.map((c) => c.name));

export function detectLayout(columns: readonly TableColumn[]): { layout: TableLayout; mapping: ColumnMapping } {
  const blank: ColumnMapping = { trace: '', outputsJson: false, inputsJson: null, key: null, time: null, decision: null, ver: null, path: null, inputs: [], outputs: [] };

  const pairTrace = find(columns, `${OUTPUT_PREFIX}${TRACE_OUTPUT}`);
  if (find(columns, '_rec') && pairTrace) {
    const lower = (c: TableColumn) => c.name.toLowerCase();
    return {
      layout: 'pair',
      mapping: {
        ...blank,
        trace: pairTrace.name,
        key: find(columns, '_rec')!.name,
        time: find(columns, '_scored_at')?.name ?? null,
        decision: find(columns, '_decision')?.name ?? null,
        ver: find(columns, '_ver')?.name ?? null,
        path: find(columns, '_path')?.name ?? null,
        inputs: columns
          .filter((c) => !META.has(lower(c)) && !lower(c).startsWith(OUTPUT_PREFIX) && !lower(c).startsWith(EXPECTED_PREFIX))
          .map((c) => ({ column: c.name, name: c.name })),
        outputs: columns
          .filter((c) => lower(c).startsWith(OUTPUT_PREFIX) && c.name !== pairTrace.name)
          .map((c) => ({ column: c.name, name: c.name.slice(OUTPUT_PREFIX.length) })),
      },
    };
  }

  const uploadTrace = find(columns, `Output_${TRACE_OUTPUT}`);
  if (uploadTrace) {
    return {
      layout: 'upload',
      mapping: {
        ...blank,
        trace: uploadTrace.name,
        key: find(columns, 'Row')?.name ?? null,
        ver: null,
        inputs: columns.filter((c) => /^Input_/i.test(c.name)).map((c) => ({ column: c.name, name: c.name.slice(6) })),
        outputs: columns
          .filter((c) => /^Output_/i.test(c.name) && c.name !== uploadTrace.name)
          .map((c) => ({ column: c.name, name: c.name.slice(7) })),
      },
    };
  }

  const outputs = find(columns, 'outputs');
  const inputs = find(columns, 'inputs');
  if (outputs && inputs && find(columns, 'app_name')) {
    return {
      layout: 'runlog',
      mapping: { ...blank, trace: outputs.name, outputsJson: true, inputsJson: inputs.name, time: find(columns, 'ran_at')?.name ?? null },
    };
  }

  const guess = columns.find((c) => c.type === 'varchar' && /trace/i.test(c.name));
  return {
    layout: 'other',
    mapping: {
      ...blank,
      trace: guess?.name ?? '',
      inputs: columns.filter((c) => c.name !== guess?.name).map((c) => ({ column: c.name, name: c.name })),
    },
  };
}

/**
 * The layout a table's columns are read with, when it can hold traces: one
 * of the known layouts, or another table with a text column named like a
 * trace. Null when nothing in it can be a trace.
 */
export function traceLayoutOf(columns: readonly TableColumn[]): TableLayout | null {
  const d = detectLayout(columns);
  return d.layout !== 'other' || d.mapping.trace ? d.layout : null;
}

/**
 * The decision and revision a record's trace names: the decision row the
 * trace starts with. Null when the trace has none.
 */
export function traceDecisionOf(record: TraceBatchRecord): { id: string; ver: string } | null {
  const value = findTraceValue(record.outputs ?? []);
  if (!value) return null;
  const first = parseTrace(value).rows[0];
  return first && first.kind === 'decision' && first.id ? { id: first.id, ver: first.ver ?? '' } : null;
}

/** The columns a mapping reads. */
export function mappedColumns(m: ColumnMapping): string[] {
  const set = new Set<string>();
  for (const c of [m.trace, m.inputsJson, m.key, m.time, m.decision, m.ver, m.path]) if (c) set.add(c);
  for (const c of [...m.inputs, ...m.outputs]) set.add(c.column);
  return [...set];
}

const parseJson = (text: string): unknown => JSON.parse(text);

/** The trace grid in a cell, null when the cell is empty or names no trace; throws when it does not parse. */
function traceOf(cell: unknown, outputsJson: boolean): unknown[] | null {
  if (cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '')) return null;
  const value = typeof cell === 'string' ? parseJson(cell) : cell;
  if (!outputsJson) {
    if (!isDatagrid(value)) throw new Error('not a DataGrid');
    return value;
  }
  // All outputs: an object by name, or a list of { name, value }.
  let grid: unknown;
  if (Array.isArray(value)) grid = value.find((o) => o && typeof o === 'object' && isTraceOutputName(String((o as { name?: unknown }).name ?? '')))?.value;
  else if (value && typeof value === 'object') {
    const key = Object.keys(value).find(isTraceOutputName);
    grid = key ? (value as Record<string, unknown>)[key] : undefined;
  }
  if (grid === undefined || grid === null) return null;
  if (typeof grid === 'string') grid = parseJson(grid);
  if (!isDatagrid(grid)) throw new Error('not a DataGrid');
  return grid;
}

export interface MappedRecord {
  record: TraceBatchRecord | null;
  /** The trace cell did not parse: the record is skipped. */
  damaged: boolean;
  ver: string | null;
}

/** One table row (column name → value) as a record of a traced batch. */
export function rowToRecord(row: Record<string, unknown>, m: ColumnMapping, position: number): MappedRecord {
  const ver = m.ver ? (String(row[m.ver] ?? '').trim() || null) : null;
  let grid: unknown[] | null;
  try {
    grid = traceOf(row[m.trace], m.outputsJson);
  } catch {
    return { record: null, damaged: true, ver };
  }
  let inputs: Record<string, unknown> = {};
  if (m.inputsJson) {
    try {
      const v = parseJson(String(row[m.inputsJson] ?? '{}'));
      if (v && typeof v === 'object' && !Array.isArray(v)) inputs = v as Record<string, unknown>;
    } catch {
      /* inputs unreadable: the path still replays */
    }
  }
  for (const c of m.inputs) inputs[c.name] = row[c.column] ?? null;
  const outputs: Array<{ name: string; value: unknown }> = m.outputs.map((c) => ({ name: c.name, value: row[c.column] ?? null }));
  if (m.outputsJson) {
    try {
      const v = parseJson(String(row[m.trace] ?? '{}'));
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [name, value] of Object.entries(v)) if (!isTraceOutputName(name)) outputs.push({ name, value });
      }
    } catch {
      /* handled above */
    }
  }
  if (grid) outputs.push({ name: TRACE_OUTPUT, value: grid });
  const key = m.key ? String(row[m.key] ?? '').trim() : '';
  return {
    record: { row: position, label: key || undefined, inputs, outputs },
    damaged: false,
    ver,
  };
}
