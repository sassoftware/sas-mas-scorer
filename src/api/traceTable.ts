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

/** A loaded table of a caslib and the columns of it that matter to the trace layouts. */
export interface ScannedTable {
  name: string;
  columns: TableColumn[];
}

/** Column names the known layouts look for; any column with "trace" in its name is kept too. */
const LAYOUT_COLUMNS = [
  '_REC', '_DECISION', '_VER', '_SCORED_AT', '_PATH', 'OUT_DECISIONTRACE', 'OUTPUT_DECISIONTRACE', 'ROW',
  'OUTPUTS', 'INPUTS', 'APP_NAME', 'RAN_AT',
];

const typeOf = (t: unknown): TableColumn['type'] => (String(t).toLowerCase() === 'double' ? 'double' : 'varchar');

/** At most this many tables are checked one action at a time when CASL cannot be run. */
const ONE_BY_ONE_CAP = 300;

/**
 * The loaded tables of a caslib with the columns the trace layouts look
 * for. One CASL program walks the tables in CAS and answers in one go; where
 * sccasl cannot be run, the tables are checked one columnInfo at a time (at
 * most ONE_BY_ONE_CAP, `partial` then says so). Only loaded tables are
 * listed: they are the ones that can be read.
 */
export function scanCaslibTables(server: string | undefined, caslib: string): Promise<{ tables: ScannedTable[]; partial: boolean }> {
  return withCasSession(async (action) => {
    const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
    if (!/[\r\n"]/.test(caslib)) {
      const code = [
        `table.tableInfo result=ti / caslib=${lit(caslib)};`,
        'out = {}; k = 0;',
        "if exists(ti, 'TableInfo') then do row over ti.TableInfo;",
        `  table.columnInfo result=ci status=st / table={caslib=${lit(caslib)}, name=row.Name};`,
        '  cols = {}; j = 0;',
        '  if st.severity = 0 then do i = 1 to dim(ci.ColumnInfo);',
        "    c = ci.ColumnInfo[i,'Column']; u = upcase(c);",
        `    if u in {${LAYOUT_COLUMNS.map(lit).join(',')}} or index(u, 'TRACE') > 0 then do; j = j + 1; cols[j] = {c, ci.ColumnInfo[i,'Type']}; end;`,
        '  end;',
        '  k = k + 1; out[k] = {row.Name, cols};',
        'end;',
        'send_response({tables=out});',
      ].join('\n');
      try {
        const r = await action('sccasl.runCasl', { code });
        const raw: unknown = r?.results?.tables;
        if (Array.isArray(raw)) {
          const tables = raw
            .filter((t): t is [unknown, unknown] => Array.isArray(t) && t.length >= 2)
            .map(([name, cols]) => ({
              name: String(name),
              columns: (Array.isArray(cols) ? cols : [])
                .filter((c): c is [unknown, unknown] => Array.isArray(c) && c.length >= 2)
                .map(([n, t]) => ({ name: String(n), type: typeOf(t) })),
            }));
          return { tables, partial: false };
        }
        if (r?.results && !raw) return { tables: [], partial: false };
      } catch {
        // sccasl not loaded or not allowed: checked one table at a time below.
      }
    }
    const ti = await action('table.tableInfo', { caslib });
    const info: CasResultTable | undefined = ti?.results?.TableInfo;
    const nameAt = column(info, 'Name');
    const names = (info?.rows ?? []).map((row) => String(row[nameAt]));
    const tables: ScannedTable[] = [];
    for (const name of names.slice(0, ONE_BY_ONE_CAP)) {
      try {
        const cols = await columnsIn(action, { caslib, name });
        tables.push({
          name,
          columns: cols.filter((c) => LAYOUT_COLUMNS.includes(c.name.toUpperCase()) || /trace/i.test(c.name)),
        });
      } catch {
        tables.push({ name, columns: [] });
      }
    }
    return { tables, partial: names.length > ONE_BY_ONE_CAP };
  }, server);
}
