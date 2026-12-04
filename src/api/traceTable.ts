// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Reading a table of traced records from CAS for the flow page: its
 * columns, counts per value (versions, runs, paths) counted in CAS, and the
 * rows themselves in pages, under a filter and a row cap.
 */

import { withCasSession, type CasAction } from './casSession';
import type { TableColumn } from '../utils/trace/tableLayout';

export interface TableRef {
  server?: string;
  caslib: string;
  name: string;
}

const tableParam = (t: TableRef, where?: string) => ({ caslib: t.caslib, name: t.name, ...(where ? { where } : {}) });

interface CasResultTable {
  schema?: Array<{ name: string }>;
  rows?: unknown[][];
}

const column = (table: CasResultTable | undefined, name: string): number =>
  (table?.schema ?? []).findIndex((c) => c.name.toLowerCase() === name.toLowerCase());

async function columnsIn(action: CasAction, t: TableRef): Promise<TableColumn[]> {
  const r = await action('table.columnInfo', { table: tableParam(t) });
  const info: CasResultTable | undefined = r?.results?.ColumnInfo;
  const c = column(info, 'Column');
  const ty = column(info, 'Type');
  return (info?.rows ?? []).map((row) => ({
    name: String(row[c]),
    type: String(row[ty]).toLowerCase() === 'double' ? 'double' : 'varchar',
  }));
}

export const readTableColumns = (t: TableRef): Promise<TableColumn[]> => withCasSession((action) => columnsIn(action, t), t.server);

export interface ValueCount {
  value: string;
  count: number;
}

/** Records per value of one column (most first), counted in CAS, and the rows the filter leaves. */
export function countValues(t: TableRef, columnName: string, where?: string): Promise<{ values: ValueCount[]; rows: number }> {
  return withCasSession(async (action) => {
    const rc = await action('simple.numRows', { table: tableParam(t, where) });
    const rows = Number(rc?.results?.numrows ?? 0);
    const r = await action('simple.freq', { table: tableParam(t, where), inputs: [columnName], includeMissing: true });
    const freq: CasResultTable | undefined = r?.results?.Frequency;
    const v = column(freq, 'FmtVar');
    const n = column(freq, 'Frequency');
    const values = (freq?.rows ?? [])
      .map((row) => ({ value: String(row[v] ?? '').trim(), count: Number(row[n]) || 0 }))
      .sort((a, b) => b.count - a.count);
    return { values, rows };
  }, t.server);
}

export interface FetchProgress {
  loaded: number;
  total: number;
}

const PAGE = 1000;

/**
 * Rows of the table as column → value, in the order of `sortBy`, at most
 * `cap` of them. Stops between pages when `signal` aborts, keeping what was
 * read. `total` is what the filter leaves in the table.
 */
export function fetchTableRows(
  t: TableRef,
  options: { vars: string[]; where?: string; sortBy?: string | null; cap: number; signal?: AbortSignal; onProgress?: (p: FetchProgress) => void },
): Promise<{ rows: Array<Record<string, unknown>>; total: number; stopped: boolean }> {
  return withCasSession(async (action) => {
    const rc = await action('simple.numRows', { table: tableParam(t, options.where) });
    const total = Number(rc?.results?.numrows ?? 0);
    const want = Math.min(total, options.cap);
    const rows: Array<Record<string, unknown>> = [];
    let stopped = false;
    for (let from = 1; from <= want; from += PAGE) {
      if (options.signal?.aborted) {
        stopped = true;
        break;
      }
      const to = Math.min(want, from + PAGE - 1);
      const r = await action('table.fetch', {
        table: { ...tableParam(t, options.where), vars: options.vars },
        from,
        to,
        maxRows: to - from + 1,
        index: false,
        ...(options.sortBy ? { sortBy: [{ name: options.sortBy, order: 'ASCENDING' }] } : {}),
      });
      const fetch: CasResultTable | undefined = r?.results?.Fetch;
      const names = (fetch?.schema ?? []).map((c) => c.name);
      for (const row of fetch?.rows ?? []) {
        const rec: Record<string, unknown> = {};
        names.forEach((n, i) => {
          rec[n] = row[i];
        });
        rows.push(rec);
      }
      options.onProgress?.({ loaded: rows.length, total });
      if ((fetch?.rows ?? []).length === 0) break;
    }
    return { rows, total, stopped };
  }, t.server);
}
