// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * One way to read a table on the Tables page, whether CAS or Compute: its
 * columns, the rows a filter leaves, and a block of rows under a filter and
 * sort.
 */

import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { registerViewCache } from '../../utils/viewCaches';
import type { GridColumn, SortKey } from '../../utils/tables/where';
import { casColumns, casCount, casRawRows, casRows } from './casViewer';
import { computeColumns, computeCount, computeCountOnly, computeRawRows, computeRows } from './computeViewer';

export interface RowQuery {
  where: string;
  sort: readonly SortKey[];
}

export interface TableReader {
  columns(): Promise<GridColumn[]>;
  count(q: RowQuery): Promise<number>;
  /** Rows a WHERE clause would leave, without preparing them for reading; skipped when `signal` is aborted before its turn. */
  countPreview(where: string, signal?: AbortSignal): Promise<number>;
  /** Rows `start`..`start + limit - 1` (0-based), formatted text, in the order of `columns`. */
  rows(q: RowQuery, start: number, limit: number, columns: readonly GridColumn[]): Promise<string[][]>;
  /** The same rows unformatted, as stored (numbers as numbers, missing as null); not kept. */
  rawRows(q: RowQuery, start: number, limit: number, columns: readonly GridColumn[]): Promise<RawRow[]>;
}

export type RawRow = Array<string | number | null>;

/** The grid's block size; the first block is fetched ahead and kept. */
export const FIRST_BLOCK = 200;
const TTL = 60_000;

// Kept per table: its columns (until reloaded), and for a minute the counts
// and first blocks of rows asked for, so reopening a table or going back to
// a filter shows at once.
const columnCache = new Map<string, Promise<GridColumn[]>>();
const timed = new Map<string, { at: number; value: Promise<unknown> }>();
registerViewCache('tablesReader', () => {
  columnCache.clear();
  timed.clear();
});

function remember<T>(key: string, make: () => Promise<T>): Promise<T> {
  const hit = timed.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value as Promise<T>;
  const value = make();
  timed.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (timed.get(key)?.value === value) timed.delete(key);
  });
  if (timed.size > 300) {
    const now = Date.now();
    for (const [k, v] of timed) if (now - v.at >= TTL) timed.delete(k);
  }
  return value;
}

/** Forgets what is kept of a table (after it is loaded or changed). */
export function forgetTable(t: TableRef): void {
  const k = tableKey(t);
  columnCache.delete(k);
  for (const key of [...timed.keys()]) if (key.startsWith(`${k}|`)) timed.delete(key);
}

const qKey = (q: RowQuery) => `${q.where}|${q.sort.map((s) => `${s.column}${s.descending ? '-' : '+'}`).join(',')}`;

export function readerFor(t: TableRef): TableReader {
  const raw = rawReader(t);
  const k = tableKey(t);
  // CAS counts under the filter alone; Compute's count also makes the sorted rows.
  const countKey = (q: RowQuery) => `${k}|count|${t.provider === 'cas' ? q.where : qKey(q)}`;
  const reader: TableReader = {
    columns: () => {
      let c = columnCache.get(k);
      if (!c) {
        c = raw.columns();
        columnCache.set(k, c);
        c.catch(() => columnCache.delete(k));
        // Ahead of the grid: the row count and the first block, unfiltered.
        const q0: RowQuery = { where: '', sort: [] };
        c.then((cols) => {
          void reader.count(q0).catch(() => undefined);
          void reader.rows(q0, 0, FIRST_BLOCK, cols).catch(() => undefined);
        }).catch(() => undefined);
      }
      return c;
    },
    count: (q) => remember(countKey(q), () => raw.count(q)),
    countPreview: (where, signal) => (t.provider === 'cas' ? reader.count({ where, sort: [] }) : raw.countPreview(where, signal)),
    rows: (q, start, limit, columns) =>
      start === 0 && limit === FIRST_BLOCK
        ? remember(`${k}|rows|${qKey(q)}|${columns.map((c) => c.name).join(',')}`, () => raw.rows(q, start, limit, columns))
        : raw.rows(q, start, limit, columns),
    rawRows: (q, start, limit, columns) => raw.rawRows(q, start, limit, columns),
  };
  return reader;
}

function rawReader(t: TableRef): TableReader {
  if (t.provider === 'cas') {
    return {
      columns: () => casColumns(t.server, t.caslib, t.name),
      count: (q) => casCount(t.server, t.caslib, t.name, q.where || undefined),
      countPreview: (where) => casCount(t.server, t.caslib, t.name, where || undefined),
      rows: (q, start, limit, columns) =>
        casRows(t.server, t.caslib, t.name, { start, limit, where: q.where || undefined, sort: q.sort, vars: columns.map((c) => c.name) }),
      rawRows: (q, start, limit, columns) =>
        casRawRows(t.server, t.caslib, t.name, { start, limit, where: q.where || undefined, sort: q.sort, vars: columns.map((c) => c.name) }),
    };
  }
  return {
    columns: () => computeColumns(t.libref, t.name),
    count: (q) => computeCount(t.libref, t.name, q.where, q.sort),
    countPreview: (where, signal) => computeCountOnly(t.libref, t.name, where, signal),
    rows: (q, start, limit) => computeRows(t.libref, t.name, { start, limit, where: q.where, sort: q.sort }),
    rawRows: (q, start, limit) => computeRawRows(t.libref, t.name, { start, limit, where: q.where, sort: q.sort }),
  };
}
