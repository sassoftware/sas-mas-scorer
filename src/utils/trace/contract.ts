// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The decision trace contract: one DataGrid output, `decisionTrace`, that a
 * traced decision appends to as a record runs. Row order is execution order.
 *
 *   kind    decision | ruleset | rule | branch | value | point
 *   id      decision ID, rule set ID, rule NAME, branching step ID,
 *           variable name, or a marker name
 *   ref     branch rows: the case taken (Yes, No, a case ID or "default")
 *   ver     the revision UUID of the asset that wrote an entry row
 *   num     value rows: a number; rows with a reason: the figure it refers to
 *   chr     value rows: a text; rows with a reason: the text it refers to
 *   reason  a short text the author wrote for the row
 *
 * Rule rows carry the rule's name, not its ID: rule IDs change with every
 * rule set version, names carry over (checked on a live SAS Viya).
 *
 * MAS and SAS Container Runtime return the grid in the same shape, with the
 * column names in upper case, so columns are matched without regard to case.
 * A grid without its metadata part is read in the column order above.
 *
 * This module only reads what the runtime returned. It never works out what
 * a decision would have done.
 */

import { isDatagrid, parseDatagrid } from '../datagrid';

/** The output that carries the trace. */
export const TRACE_OUTPUT = 'decisionTrace';
/** The optional integer input that sets how much is traced. */
export const TRACE_LEVEL_INPUT = 'decisionTraceLevel';

/**
 * Working variables the trace actions and markers use. They are outputs of a
 * traced decision, but not results: the scorer lists them apart.
 */
export const TRACE_HELPER_VARIABLES = [
  'decisionTraceRow',
  'decisionTraceKind',
  'decisionTraceId',
  'decisionTraceRef',
  'decisionTraceVer',
  'decisionTraceReason',
  'decisionTraceNum',
  'decisionTraceChr',
] as const;

export const TRACE_COLUMNS = ['kind', 'id', 'ref', 'ver', 'num', 'chr', 'reason'] as const;
export type TraceColumn = (typeof TRACE_COLUMNS)[number];

export const TRACE_ROW_KINDS = ['decision', 'ruleset', 'rule', 'branch', 'value', 'point'] as const;
export type TraceRowKind = (typeof TRACE_ROW_KINDS)[number];

/** Trace levels, as the optional level input takes them. */
export const TRACE_LEVELS = [
  { value: 0, label: 'Off', detail: 'No rows' },
  { value: 1, label: 'Rules', detail: 'Rule sets and the rules that fired' },
  { value: 2, label: 'Branches', detail: 'Rules, plus the branch each record took' },
  { value: 3, label: 'Full', detail: 'Branches, plus watched values' },
] as const;
export const DEFAULT_TRACE_LEVEL = 3;

export interface TraceRow {
  /** Position in the grid, from 0. */
  index: number;
  kind: TraceRowKind;
  id: string;
  ref: string | null;
  ver: string | null;
  num: number | null;
  chr: string | null;
  reason: string | null;
}

export type TraceProblem =
  | { kind: 'noColumns'; detail: string }
  | { kind: 'unknownKind'; index: number; value: string }
  | { kind: 'missingId'; index: number }
  | { kind: 'badNumber'; index: number; value: string };

export interface ParsedTrace {
  rows: TraceRow[];
  /** Rows that could not be read, with the reason. Readable rows are kept. */
  problems: TraceProblem[];
  /** True when the grid carried its column names; false when the fixed order was assumed. */
  hadMetadata: boolean;
}

const lower = (s: string): string => s.toLowerCase();

/** True for a name that is the trace output, in any case. */
export const isTraceOutputName = (name: string): boolean => lower(name) === lower(TRACE_OUTPUT);

/** True for the optional trace level input, in any case. */
export const isTraceLevelInputName = (name: string): boolean => lower(name) === lower(TRACE_LEVEL_INPUT);

const HELPERS = new Set(TRACE_HELPER_VARIABLES.map(lower));
/** True for a trace working variable (see TRACE_HELPER_VARIABLES), in any case. */
export const isTraceHelperName = (name: string): boolean => HELPERS.has(lower(name));

/** True for any name the trace contract owns: the output, the level input or a helper. */
export const isTraceVariableName = (name: string): boolean =>
  isTraceOutputName(name) || isTraceLevelInputName(name) || isTraceHelperName(name);

/**
 * The trace value among a step's outputs, or null when the decision is not
 * traced. MAS may return output names in a different case than the signature.
 */
export function findTraceValue(outputs: ReadonlyArray<{ name: string; value: unknown }>): unknown[] | null {
  const out = outputs.find((o) => isTraceOutputName(o.name));
  if (!out) return null;
  return isDatagrid(out.value) ? out.value : null;
}

const text = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = typeof v === 'string' ? v : String(v);
  return s.trim() === '' ? null : s;
};

/**
 * Read a trace grid into rows. Rows whose kind is unknown or whose id is
 * missing are reported as problems and left out; every other row is kept in
 * its position, so the order is the runtime's order.
 */
export function parseTrace(value: unknown[]): ParsedTrace {
  const { headers, rows } = parseDatagrid(value);
  const problems: TraceProblem[] = [];

  // Column positions: by name when the grid names them, else the fixed order.
  const pos = new Map<TraceColumn, number>();
  if (headers && headers.length > 0) {
    headers.forEach((h, i) => {
      const col = TRACE_COLUMNS.find((c) => c === lower(String(h)));
      if (col && !pos.has(col)) pos.set(col, i);
    });
    if (!pos.has('kind') || !pos.has('id')) {
      problems.push({ kind: 'noColumns', detail: `The grid has no ${!pos.has('kind') ? 'kind' : 'id'} column.` });
      return { rows: [], problems, hadMetadata: true };
    }
  } else {
    TRACE_COLUMNS.forEach((c, i) => pos.set(c, i));
  }

  const cell = (row: unknown[], col: TraceColumn): unknown => {
    const i = pos.get(col);
    return i === undefined ? undefined : row[i];
  };

  const out: TraceRow[] = [];
  rows.forEach((raw, index) => {
    if (!Array.isArray(raw)) return;
    const kindText = text(cell(raw, 'kind'));
    const kind = TRACE_ROW_KINDS.find((k) => k === (kindText ? lower(kindText.trim()) : ''));
    if (!kind) {
      problems.push({ kind: 'unknownKind', index, value: kindText ?? '' });
      return;
    }
    const id = text(cell(raw, 'id'));
    if (!id) {
      problems.push({ kind: 'missingId', index });
      return;
    }
    let num: number | null = null;
    const n = cell(raw, 'num');
    if (typeof n === 'number' && Number.isFinite(n)) num = n;
    else if (n !== null && n !== undefined && String(n).trim() !== '') {
      problems.push({ kind: 'badNumber', index, value: String(n) });
    }
    out.push({
      index,
      kind,
      id: id.trim(),
      ref: text(cell(raw, 'ref'))?.trim() ?? null,
      ver: text(cell(raw, 'ver'))?.trim() ?? null,
      num,
      chr: text(cell(raw, 'chr')),
      reason: text(cell(raw, 'reason')),
    });
  });

  return { rows: out, problems, hadMetadata: !!headers && headers.length > 0 };
}
