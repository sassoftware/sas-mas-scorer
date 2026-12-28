// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CAS for the Tables page: the caslibs and tables of a server, and one
 * long-lived CAS session per server that reads them. A short session per
 * call (withCasSession) costs 0.5–0.8 s; the viewer keeps one, with an idle
 * timeout, and runs its actions one at a time (a CAS session runs one action
 * at a time). A session that has ended is replaced once, quietly.
 */

import { deleteOnLeave, sasViyaClient } from '../client';
import { getCasServers, getCaslibs, type CasLib, type CasServer } from '../cas';
import { paginateCollection } from '../paginate';
import { registerViewCache } from '../../utils/viewCaches';
import type { ViyaApiError } from '../../utils/apiErrors';
import type { GridColumn, SortKey } from '../../utils/tables/where';

const JSON_HEADERS = { headers: { 'Content-Type': 'application/json', Accept: 'application/json' } };
/** Idle timeout set on the viewer's sessions, in seconds. */
const IDLE_SECONDS = 1800;

export type { CasLib, CasServer };
export const listCasServers = (): Promise<CasServer[]> => getCasServers();
export const listCaslibs = (server: string): Promise<CasLib[]> => getCaslibs(server);

/** A table of a caslib, loaded or only saved in its data source. */
export interface CasTableEntry {
  name: string;
  loaded: boolean;
  /** The file or database table it is loaded from. */
  sourceTableName?: string;
  size?: number;
  rowCount?: number;
  columnCount?: number;
  modified?: string;
  owner?: string;
}

interface DataTableItem {
  name: string;
  attributes?: {
    state?: string;
    sourceTableName?: string;
    size?: number;
    rowCount?: number;
    columnCount?: number;
    time?: string;
    sourceTableLastModified?: string;
    owner?: string;
  };
}

/**
 * One block of a caslib's tables (loaded and not loaded), by name, from
 * `start`; `total` is the caslib's table count.
 */
export async function listCasTables(server: string, caslib: string, start: number, limit: number): Promise<{ items: CasTableEntry[]; total: number }> {
  const source = `cas~fs~${encodeURIComponent(server)}~fs~${encodeURIComponent(caslib)}`;
  const page = await paginateCollection<DataTableItem>(`/dataTables/dataSources/${source}/tables`, {
    params: { sortBy: 'name' },
    headers: { Accept: 'application/json' },
    start,
    pageSize: limit,
    maxPages: 1,
  });
  const items = page.items.map((t) => ({
    name: t.name,
    loaded: t.attributes?.state !== 'unloaded',
    sourceTableName: t.attributes?.sourceTableName,
    size: t.attributes?.size,
    rowCount: t.attributes?.rowCount,
    columnCount: t.attributes?.columnCount,
    modified: t.attributes?.sourceTableLastModified ?? t.attributes?.time,
    owner: t.attributes?.owner,
  }));
  return { items, total: page.total ?? start + items.length };
}

/** One CAS table as the tables list would show it, or null when the caslib has no such table. */
export async function casTableEntry(server: string, caslib: string, name: string): Promise<CasTableEntry | null> {
  const source = `cas~fs~${encodeURIComponent(server)}~fs~${encodeURIComponent(caslib)}`;
  try {
    const r = await sasViyaClient.get(`/dataTables/dataSources/${source}/tables/${encodeURIComponent(name)}`, { headers: { Accept: 'application/json' } });
    const t = r.data as DataTableItem;
    return {
      name: t.name,
      loaded: t.attributes?.state !== 'unloaded',
      sourceTableName: t.attributes?.sourceTableName,
      size: t.attributes?.size,
      rowCount: t.attributes?.rowCount,
      columnCount: t.attributes?.columnCount,
      modified: t.attributes?.sourceTableLastModified ?? t.attributes?.time,
      owner: t.attributes?.owner,
    };
  } catch (e) {
    if ((e as { status?: number }).status === 404 || (e as { response?: { status?: number } }).response?.status === 404) return null;
    throw e;
  }
}

// --- The viewer's session per server ---

interface CasResultTable {
  schema?: Array<{ name: string; label?: string; type?: string }>;
  rows?: unknown[][];
}

interface Session {
  id: Promise<string>;
  /** An action is running (a session runs one at a time). */
  busy: boolean;
  /** Waiting to run: normal work in order, then the low-priority work in order. */
  waiting: Array<{ low: boolean; start: () => Promise<unknown> }>;
}

/**
 * Runs `task` when the session is free. Low-priority work (statistics, the
 * table profile, details) waits behind the rest, so a grid read asked for
 * while statistics are queued goes first; what is running is not stopped.
 */
function schedule<T>(s: Session, low: boolean, task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const item = { low, start: () => task().then(resolve, reject) };
    const at = low ? -1 : s.waiting.findIndex((w) => w.low);
    if (at < 0) s.waiting.push(item);
    else s.waiting.splice(at, 0, item);
    pump(s);
  });
}

function pump(s: Session): void {
  if (s.busy) return;
  const next = s.waiting.shift();
  if (!next) return;
  s.busy = true;
  void next.start().finally(() => {
    s.busy = false;
    pump(s);
  });
}

const sessions = new Map<string, Session>();
const endedListeners = new Set<(server: string | null) => void>();

/** Told when a viewer session is gone (with what it held); null = every server. */
export function onCasSessionEnded(cb: (server: string | null) => void): () => void {
  endedListeners.add(cb);
  return () => {
    endedListeners.delete(cb);
  };
}
const ended = (server: string | null) => endedListeners.forEach((f) => f(server));

const base = (server: string) => `/casProxy/servers/${encodeURIComponent(server)}/cas`;

async function startSession(server: string): Promise<string> {
  const r = await sasViyaClient.post(`${base(server)}/sessions`, { name: 'SAS MAS Scorer Tables' }, JSON_HEADERS);
  const id: string = r.data.session;
  await sasViyaClient
    .post(`${base(server)}/sessions/${id}/actions/session.timeout`, { time: IDLE_SECONDS }, JSON_HEADERS)
    .catch(() => undefined);
  return id;
}

function sessionFor(server: string): Session {
  let s = sessions.get(server);
  if (!s) {
    s = { id: startSession(server), busy: false, waiting: [] };
    s.id.catch(() => sessions.delete(server));
    sessions.set(server, s);
  }
  return s;
}

const ENDED = /session.*(not found|does not exist|no longer|expired|terminated)|404/i;

function errorOf(name: string, data: { log?: string; disposition?: { formattedStatus?: string } }): Error {
  const line = String(data?.log ?? '').split('\n').find((l) => l.startsWith('ERROR:'));
  return new Error(line?.replace(/^ERROR:\s*/, '') || data?.disposition?.formattedStatus || `${name} failed`);
}

/**
 * Runs one CAS action in the server's viewer session, after the actions
 * queued before it (`low`: after the others too). Rejects with CAS's own error message.
 */
export function casAction(
  server: string,
  name: string,
  params: Record<string, unknown>,
  opts: { low?: boolean; retry?: boolean } = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const { low = false, retry = true } = opts;
  const s = sessionFor(server);
  const run = async () => {
    const id = await s.id;
    try {
      const r = await sasViyaClient.post(`${base(server)}/sessions/${id}/actions/${name}`, params, JSON_HEADERS);
      if (r.data?.disposition?.severity === 'Error') throw errorOf(name, r.data);
      return r.data;
    } catch (e) {
      const status = (e as ViyaApiError)?.status;
      if (retry && (status === 404 || ENDED.test(String((e as Error)?.message)))) {
        if (sessions.get(server) === s) {
          sessions.delete(server);
          ended(server);
        }
        return casAction(server, name, params, { low, retry: false });
      }
      throw e;
    }
  };
  return schedule(s, low, run);
}

/**
 * Loads text into the viewer session with table.upload (the file is the body
 * and the action's parameters travel in the JSON-Parameters header).
 */
export function casUpload(server: string, file: string, params: Record<string, unknown>): Promise<void> {
  const s = sessionFor(server);
  const go = async () => {
    const id = await s.id;
    const r = await sasViyaClient.put(`${base(server)}/sessions/${id}/actions/table.upload`, file, {
      headers: { 'Content-Type': 'binary/octet-stream', Accept: 'application/json', 'JSON-Parameters': JSON.stringify(params) },
    });
    if (r.data?.disposition?.severity === 'Error') throw errorOf('table.upload', r.data);
  };
  return schedule(s, false, go);
}

/** Ends every viewer session (sign-out, connection switch; `leaving`: the page is closing). */
export function endCasViewerSessions(leaving = false): void {
  for (const [server, s] of sessions) {
    s.id
      .then(async (id) => {
        const path = `${base(server)}/sessions/${id}`;
        if (leaving) deleteOnLeave(path);
        else await sasViyaClient.delete(path);
      })
      .catch(() => undefined);
  }
  sessions.clear();
  ended(null);
}

registerViewCache('tablesCasSessions', () => endCasViewerSessions());

const col = (t: CasResultTable | undefined, name: string) =>
  (t?.schema ?? []).findIndex((c) => c.name.toLowerCase() === name.toLowerCase());

const tableParam = (caslib: string, name: string, where?: string) => ({ caslib, name, ...(where ? { where } : {}) });

/** The table's columns, in table order. */
export async function casColumns(server: string, caslib: string, name: string): Promise<GridColumn[]> {
  const r = await casAction(server, 'table.columnInfo', { table: tableParam(caslib, name) });
  const info: CasResultTable | undefined = r?.results?.ColumnInfo;
  const [c, l, ty, len, fmt, fw, fd] = ['Column', 'Label', 'Type', 'RawLength', 'Format', 'NFL', 'NFD'].map((n) => col(info, n));
  return (info?.rows ?? []).map((row) => {
    const type = String(row[ty] ?? '').toLowerCase();
    // Format name, width (NFL) and decimals (NFD): DOLLAR12.2, DATE9.
    const format = fmt >= 0 && row[fmt] ? `${row[fmt]}${fw >= 0 && Number(row[fw]) ? row[fw] : ''}.${fd >= 0 && Number(row[fd]) ? row[fd] : ''}` : undefined;
    return {
      name: String(row[c]),
      label: l >= 0 && row[l] ? String(row[l]) : undefined,
      kind: type === 'char' || type === 'varchar' ? 'char' : 'num',
      length: len >= 0 ? Number(row[len]) || undefined : undefined,
      format,
    } as GridColumn;
  });
}

/** Rows the filter leaves. */
export async function casCount(server: string, caslib: string, name: string, where?: string): Promise<number> {
  const r = await casAction(server, 'simple.numRows', { table: tableParam(caslib, name, where) });
  return Number(r?.results?.numrows ?? 0);
}

/**
 * The sort of a block of rows. Each block is its own fetch, and CAS may put
 * rows with equal keys in another order each time, so blocks would repeat some
 * rows and miss others. The table's other columns follow as the last keys:
 * only rows that are the same in every column can then change places.
 */
function sortParam(sort: readonly SortKey[] | undefined, vars: readonly string[]) {
  if (!sort || sort.length === 0) return {};
  const used = new Set(sort.map((s) => s.column.toLowerCase()));
  return {
    sortBy: [
      ...sort.map((s) => ({ name: s.column, order: s.descending ? 'DESCENDING' : 'ASCENDING' })),
      ...vars.filter((v) => !used.has(v.toLowerCase())).map((v) => ({ name: v, order: 'ASCENDING' })),
    ],
  };
}

/** Rows `start`..`start + limit - 1` (0-based) under the filter and sort, formatted, in column order; `vars` names every column of the table. */
export async function casRows(
  server: string,
  caslib: string,
  name: string,
  opts: { start: number; limit: number; where?: string; sort?: readonly SortKey[]; vars: string[] },
): Promise<string[][]> {
  const from = opts.start + 1;
  const to = opts.start + opts.limit;
  const r = await casAction(server, 'table.fetch', {
    table: { ...tableParam(caslib, name, opts.where), vars: opts.vars },
    from,
    to,
    maxRows: opts.limit,
    index: false,
    format: true,
    ...sortParam(opts.sort, opts.vars),
  });
  const fetch: CasResultTable | undefined = r?.results?.Fetch;
  return (fetch?.rows ?? []).map((row) => row.map((v) => (v === null || v === undefined ? '' : String(v).trim())));
}

/** The same rows unformatted, as stored: numbers as numbers, missing as null. */
export async function casRawRows(
  server: string,
  caslib: string,
  name: string,
  opts: { start: number; limit: number; where?: string; sort?: readonly SortKey[]; vars: string[] },
): Promise<Array<Array<string | number | null>>> {
  const r = await casAction(server, 'table.fetch', {
    table: { ...tableParam(caslib, name, opts.where), vars: opts.vars },
    from: opts.start + 1,
    to: opts.start + opts.limit,
    maxRows: opts.limit,
    index: false,
    format: false,
    ...sortParam(opts.sort, opts.vars),
  });
  const fetch: CasResultTable | undefined = r?.results?.Fetch;
  return (fetch?.rows ?? []).map((row) => row.map((v) => (v === undefined ? null : (v as string | number | null))));
}

/**
 * Loads a table that is only saved in its caslib into the viewer's session
 * (session scope: no one else sees it, nothing is promoted). Ends with the
 * session.
 */
export async function casLoadForViewer(server: string, caslib: string, name: string, sourceTableName: string): Promise<void> {
  await casAction(server, 'table.loadTable', {
    caslib,
    path: sourceTableName,
    casOut: { caslib, name, replace: false },
  });
}

/** Rows, columns and size of a loaded table (table.tableInfo). */
export async function casTableInfo(server: string, caslib: string, name: string): Promise<Record<string, unknown> | null> {
  const r = await casAction(server, 'table.tableInfo', { caslib, name });
  const t: CasResultTable | undefined = r?.results?.TableInfo;
  const row = t?.rows?.[0];
  if (!t || !row) return null;
  const out: Record<string, unknown> = {};
  (t.schema ?? []).forEach((c, i) => {
    out[c.name] = row[i];
  });
  return out;
}
