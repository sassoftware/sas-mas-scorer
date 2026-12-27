// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The history of a table as SAS MAS Scorer records it. The catalog keeps only
 * the last versions of a table's record (ten were the most seen, and reloads
 * and edits use them up too), so a longer "how it was before" exists only
 * where the app wrote it down: a snapshot row per change seen,
 * appended to a CAS table (CASUSER.MAS_SCORER_TABLE_HISTORY unless another
 * caslib is set; a shared caslib makes it a team history) and saved to its
 * caslib, so it outlives a CAS restart. Nothing before the first snapshot is
 * invented.
 */

import { casAction, casUpload, listCasServers } from './casViewer';
import type { Governance } from './catalog';
import { COLUMN_METRICS } from './profile';
import { sasString } from '../../utils/tables/where';

export const HISTORY_TABLE = 'MAS_SCORER_TABLE_HISTORY';
const SETTINGS_KEY = 'mas-scorer:tables:history';

export interface HistorySettings {
  enabled: boolean;
  caslib: string;
}

export function historySettings(): HistorySettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { enabled: false, caslib: 'CASUSER', ...JSON.parse(raw) };
  } catch {
    // fall through
  }
  return { enabled: false, caslib: 'CASUSER' };
}

export function saveHistorySettings(s: HistorySettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // private mode
  }
}

export interface Snapshot {
  table_key: string;
  snapshot_at: string;
  user_id: string;
  run_id: string;
  analysed_at: string;
  row_count: number;
  column_count: number;
  data_size: number;
  completeness: number;
  review_status: string;
  important_fields: string;
  /** JSON: string[] of term names (table and "COLUMN: term"). */
  terms: string;
  /** JSON: string[] of tag names. */
  tags: string;
  /** JSON: string[] of contact names. */
  contacts: string;
  /**
   * JSON: Array<[column, missing %, distinct, metrics?]>, where metrics holds
   * the catalog's column profile metrics (COLUMN_METRICS keys) from 2026-12-08 on.
   */
  columns: string;
}

const num = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? NaN : Number(v));

/** The snapshot of what the catalog says now. */
export function snapshotOf(key: string, user: string, g: Governance): Snapshot | null {
  if (!g.table) return null;
  const a = g.table.attributes ?? {};
  const terms = [
    ...g.tableTerms.map((t) => t.name),
    ...g.columns.flatMap((c) => c.terms.map((t) => `${c.instance.name}: ${t.name}`)),
  ].sort();
  const rows = num(a.rowCount);
  const cols = g.columns
    .map((c) => {
      const ca = c.instance.attributes ?? {};
      const missing = num(ca.missingCount ?? ca.missingValueCount);
      const metrics: Record<string, number> = {};
      for (const m of COLUMN_METRICS) {
        const v = num(ca[m.key]);
        if (Number.isFinite(v)) metrics[m.key] = v;
      }
      return [
        c.instance.name,
        Number.isFinite(missing) && rows > 0 ? Math.round((missing / rows) * 1000) / 10 : null,
        num(ca.cardinalityCount ?? ca.distinctCount),
        metrics,
      ];
    })
    .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return {
    table_key: key,
    snapshot_at: new Date().toISOString(),
    user_id: user,
    run_id: String(a.runId ?? ''),
    analysed_at: String(a.analysisTimeStamp ?? ''),
    row_count: rows,
    column_count: num(a.columnCount),
    data_size: num(a.dataSize),
    completeness: num(a.completenessPercent),
    review_status: String(a.reviewStatus ?? ''),
    important_fields: String(a.mostImportantFields ?? ''),
    terms: JSON.stringify(terms),
    tags: JSON.stringify(g.tags.map((t) => t.name).sort()),
    contacts: JSON.stringify(g.contacts.map((c) => c.name).sort()),
    columns: JSON.stringify(cols),
  };
}

let server: Promise<string> | null = null;
const firstServer = () => {
  if (!server) {
    server = listCasServers().then((s) => {
      if (!s[0]) throw new Error('No CAS server is available.');
      return s[0].name;
    });
    server.catch(() => {
      server = null;
    });
  }
  return server;
};

/** Loads the saved history table when it is not in memory. True when it exists. */
async function ensureLoaded(srv: string, caslib: string): Promise<boolean> {
  const e = await casAction(srv, 'table.tableExists', { caslib, name: HISTORY_TABLE });
  if (Number(e?.results?.exists ?? 0) > 0) return true;
  try {
    await casAction(srv, 'table.loadTable', { caslib, path: `${HISTORY_TABLE}.sashdat`, casOut: { caslib, name: HISTORY_TABLE, promote: true } });
    return true;
  } catch {
    return false;
  }
}

const csvCell = (v: string | number) =>
  typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : `"${v.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;

/** Appends a snapshot and saves the table to its caslib. */
export async function appendSnapshot(caslib: string, snap: Snapshot): Promise<void> {
  const srv = await firstServer();
  const entries = Object.entries(snap) as Array<[string, string | number]>;
  const csv = `${entries.map(([k]) => k).join(',')}\n${entries.map(([, v]) => csvCell(v)).join(',')}\n`;
  await casUpload(srv, csv, {
    casout: { caslib: 'casuser', name: '_mss_hist_row', replace: true },
    importOptions: { fileType: 'csv', getNames: true, vars: entries.map(([name, v]) => ({ name, type: typeof v === 'number' ? 'double' : 'varchar' })) },
  });
  const exists = await ensureLoaded(srv, caslib);
  await casAction(srv, 'datastep.runCode', {
    code: exists
      ? `data ${caslib}.${HISTORY_TABLE}(append=yes); set casuser._mss_hist_row; run;`
      : `data ${caslib}.${HISTORY_TABLE}(promote=yes); set casuser._mss_hist_row; run;`,
  });
  await casAction(srv, 'table.save', { table: { caslib, name: HISTORY_TABLE }, caslib, name: `${HISTORY_TABLE}.sashdat`, replace: true });
}

/** The snapshots of one table, oldest first. */
export async function readHistory(caslib: string, key: string): Promise<Snapshot[]> {
  const srv = await firstServer();
  if (!(await ensureLoaded(srv, caslib))) return [];
  const r = await casAction(srv, 'table.fetch', {
    table: { caslib, name: HISTORY_TABLE, where: `table_key = ${sasString(key)}` },
    sortBy: [{ name: 'snapshot_at', order: 'ASCENDING' }],
    maxRows: 500,
    to: 500,
    index: false,
  });
  const f = r?.results?.Fetch as { schema?: Array<{ name: string }>; rows?: unknown[][] } | undefined;
  const names = (f?.schema ?? []).map((c) => c.name);
  return (f?.rows ?? []).map((row) => {
    const o: Record<string, unknown> = {};
    names.forEach((n, i) => {
      o[n] = typeof row[i] === 'string' ? (row[i] as string).trim() : row[i];
    });
    return o as unknown as Snapshot;
  });
}

export interface Change {
  at: string;
  text: string;
}

const list = (json: string): string[] => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

/** A snapshot's column names, parsed once (the columns JSON holds every column's metrics). */
const columnNames = new WeakMap<Snapshot, string[]>();
const colNames = (s: Snapshot): string[] => {
  let names = columnNames.get(s);
  if (!names) {
    try {
      names = (JSON.parse(s.columns) as Array<[string]>).map((c) => c[0]);
    } catch {
      names = [];
    }
    columnNames.set(s, names);
  }
  return names;
};

/** What changed from one snapshot to the next, in words. */
export function changesBetween(prev: Snapshot, next: Snapshot): string[] {
  const out: string[] = [];
  const diff = (label: string, a: string[], b: string[]) => {
    const inA = new Set(a);
    const inB = new Set(b);
    const added = b.filter((x) => !inA.has(x));
    const removed = a.filter((x) => !inB.has(x));
    if (added.length) out.push(`${label} added: ${added.join(', ')}`);
    if (removed.length) out.push(`${label} removed: ${removed.join(', ')}`);
  };
  if (num(prev.row_count) !== num(next.row_count)) out.push(`Rows ${num(prev.row_count).toLocaleString()} → ${num(next.row_count).toLocaleString()}`);
  diff('Columns', colNames(prev), colNames(next));
  if (num(prev.completeness) !== num(next.completeness)) out.push(`Completeness ${prev.completeness}% → ${next.completeness}%`);
  if (prev.review_status !== next.review_status) out.push(`Review status ${prev.review_status || 'none'} → ${next.review_status || 'none'}`);
  diff('Terms', list(prev.terms), list(next.terms));
  diff('Tags', list(prev.tags), list(next.tags));
  diff('Contacts', list(prev.contacts), list(next.contacts));
  return out;
}

/** Whether `snap` says something the last recorded snapshot does not. */
export function differsFrom(last: Snapshot | undefined, snap: Snapshot): boolean {
  if (!last) return true;
  return last.run_id !== snap.run_id || changesBetween(last, snap).length > 0;
}
