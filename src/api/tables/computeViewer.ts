// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Compute for the Tables page: one compute session per app, in the context
 * the user picks (SAS Studio compute context by default). It is started in
 * the background when the page first needs it (about 15 s), reused for every
 * call, and the calls run one at a time, because a session runs one job at a
 * time. A session that has ended is replaced once, and the page is told so
 * (WORK tables from before are gone).
 *
 * Sorting and filtering with a total go through a WORK table made with PROC
 * SQL: the rows API's `sortBy` is not a data sort, and its `where` returns no
 * count. A table, not a view: a sorted view sorts the whole table again for
 * every block of rows read (half a second a block at 2 million rows), a
 * stored result is read straight. The last few are kept; older ones are dropped.
 */

import { deleteOnLeave, sasViyaClient } from '../client';
import { fetchAllPaginated, paginateCollection } from '../paginate';
import { registerViewCache } from '../../utils/viewCaches';
import type { ViyaApiError } from '../../utils/apiErrors';
import { orderByClause, type GridColumn, type SortKey } from '../../utils/tables/where';

export interface ComputeContext {
  id: string;
  name: string;
}

export const DEFAULT_CONTEXT_NAME = 'SAS Studio compute context';
const CONTEXT_KEY = 'mas-scorer:tables:computeContext';

/** Every compute context the user can use, by name. */
export async function listComputeContexts(): Promise<ComputeContext[]> {
  const items = await fetchAllPaginated<ComputeContext>('/compute/contexts', {
    headers: { Accept: 'application/json' },
    pageSize: 200,
  });
  return items.map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The context picked before, if any. */
export function savedContext(): ComputeContext | null {
  try {
    const raw = localStorage.getItem(CONTEXT_KEY);
    return raw ? (JSON.parse(raw) as ComputeContext) : null;
  } catch {
    return null;
  }
}

export function saveContext(c: ComputeContext): void {
  try {
    localStorage.setItem(CONTEXT_KEY, JSON.stringify(c));
  } catch {
    // private mode: the choice lasts for this visit
  }
}

/** The saved context if it still exists, else SAS Studio compute context, else the first. */
export function pickContext(all: readonly ComputeContext[]): ComputeContext | null {
  const saved = savedContext();
  return (
    (saved && all.find((c) => c.id === saved.id)) ||
    all.find((c) => c.name === DEFAULT_CONTEXT_NAME) ||
    all[0] ||
    null
  );
}

// --- The session ---

export type SessionState = 'off' | 'starting' | 'ready' | 'busy' | 'failed';

export interface SessionStatus {
  state: SessionState;
  context: ComputeContext | null;
  /** Why it failed, or a note for the user (the session was replaced). */
  message?: string;
}

let status: SessionStatus = { state: 'off', context: null };
let sessionId: Promise<string> | null = null;
/** A call is running (a session runs one job at a time). */
let busy = false;
/** Waiting calls: normal ones in order, then the low-priority ones in order. */
const waiting: Array<{ low: boolean; start: () => Promise<unknown> }> = [];
let pending = 0;

function pump(): void {
  if (busy) return;
  const next = waiting.shift();
  if (!next) return;
  busy = true;
  void next.start().finally(() => {
    busy = false;
    pump();
  });
}
const listeners = new Set<(s: SessionStatus) => void>();

function setStatus(next: Partial<SessionStatus>): void {
  status = { ...status, ...next };
  for (const l of listeners) l(status);
}

export function sessionStatus(): SessionStatus {
  return status;
}

export function onSessionStatus(listener: (s: SessionStatus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function createSession(context: ComputeContext): Promise<string> {
  setStatus({ state: 'starting', context, message: undefined });
  try {
    const r = await sasViyaClient.post(
      `/compute/contexts/${encodeURIComponent(context.id)}/sessions`,
      { name: 'SAS MAS Scorer Tables' },
      { headers: { 'Content-Type': 'application/vnd.sas.compute.session.request+json', Accept: 'application/json' }, timeout: 180000 },
    );
    setStatus({ state: 'ready' });
    return r.data.id as string;
  } catch (e) {
    setStatus({ state: 'failed', message: (e as Error).message });
    throw e;
  }
}

/** Starts the session in this context (ending one in another context first). */
export function chooseContext(context: ComputeContext): void {
  if (status.context?.id === context.id && sessionId) return;
  endComputeSession();
  saveContext(context);
  setStatus({ state: 'off', context, message: undefined });
}

/** The session id, starting the session when there is none. */
function session(): Promise<string> {
  if (!status.context) return Promise.reject(new Error('No compute context is chosen.'));
  if (!sessionId) {
    sessionId = createSession(status.context);
    sessionId.catch(() => {
      sessionId = null;
    });
  }
  return sessionId;
}

/** Starts the session now, in the background (the page opens it early). */
export function warmUp(): void {
  session().catch(() => undefined);
}

const isEnded = (e: unknown) => {
  const s = (e as ViyaApiError)?.status;
  return s === 404 || s === 410 || /session.*(not found|does not exist|ended|terminated)/i.test(String((e as Error)?.message));
};

/**
 * Runs `work` with the session id, after the calls queued before it; one
 * quiet restart if the session has ended. `low` (statistics, the profile):
 * after the other calls too, so the grid's reads do not wait for them.
 */
function run<T>(work: (sid: string) => Promise<T>, low = false): Promise<T> {
  const attempt = async (retry: boolean): Promise<T> => {
    const sid = await session();
    try {
      return await work(sid);
    } catch (e) {
      if (retry && isEnded(e)) {
        sessionId = null;
        views.clear();
        const next = await attempt(false);
        setStatus({ message: 'The compute session had ended, so a new one was started. WORK tables from before are gone.' });
        return next;
      }
      throw e;
    }
  };
  pending += 1;
  if (status.state === 'ready') setStatus({ state: 'busy' });
  const next = new Promise<T>((resolve, reject) => {
    const item = { low, start: () => attempt(true).then(resolve, reject) };
    const at = low ? -1 : waiting.findIndex((w) => w.low);
    if (at < 0) waiting.push(item);
    else waiting.splice(at, 0, item);
    pump();
  });
  return next.finally(() => {
    pending -= 1;
    if (pending === 0 && status.state === 'busy') setStatus({ state: 'ready' });
  });
}

/** Ends the session (sign-out, connection switch, context change; `leaving`: the page is closing). */
export function endComputeSession(leaving = false): void {
  const s = sessionId;
  sessionId = null;
  views.clear();
  s?.then(async (id) => {
    const path = `/compute/sessions/${encodeURIComponent(id)}`;
    if (leaving) deleteOnLeave(path);
    else await sasViyaClient.delete(path);
  }).catch(() => undefined);
  setStatus({ state: 'off', message: undefined });
}

registerViewCache('tablesComputeSession', () => endComputeSession());

const sess = (sid: string) => `/compute/sessions/${encodeURIComponent(sid)}`;
const dataPath = (sid: string, lib: string, table?: string) =>
  `${sess(sid)}/data/${encodeURIComponent(lib)}${table !== undefined ? `/${encodeURIComponent(table)}` : ''}`;

// --- Libraries and tables ---

export interface ComputeLibrary {
  libref: string;
  /** Engine (V9, CAS, ORACLE, ...), read for the icon; undefined until known. */
  engine?: string;
}

export function listLibraries(): Promise<ComputeLibrary[]> {
  return run(async (sid) => {
    const items = await fetchAllPaginated<{ id: string; name?: string }>(`${sess(sid)}/data`, {
      headers: { Accept: 'application/json' },
      pageSize: 500,
    });
    return items.map((l) => ({ libref: l.name ?? l.id })).sort((a, b) => a.libref.localeCompare(b.libref));
  });
}

/** A library's engine (V9, CAS, ORACLE, ...). */
export function libraryEngine(libref: string): Promise<string | undefined> {
  return run(async (sid) => {
    const r = await sasViyaClient.get(dataPath(sid, libref), { headers: { Accept: 'application/json' } });
    return (r.data?.engineName as string | undefined) ?? undefined;
  });
}

export interface ComputeTableEntry {
  name: string;
  /** DATA or VIEW. */
  type?: string;
}

export function listComputeTables(libref: string, start: number, limit: number): Promise<{ items: ComputeTableEntry[]; total: number }> {
  return run(async (sid) => {
    const page = await paginateCollection<{ id: string; name?: string; type?: string }>(dataPath(sid, libref), {
      headers: { Accept: 'application/vnd.sas.collection+json' },
      start,
      pageSize: limit,
      maxPages: 1,
    });
    const items = page.items.map((t) => ({ name: t.name ?? t.id, type: t.type }));
    return { items, total: page.total ?? start + items.length };
  });
}

interface ComputeColumnItem {
  name: string;
  type?: string;
  length?: number;
  label?: string;
  format?: { name?: string; width?: number; precision?: number; formatString?: string } | string;
  index?: number;
}

/** A format as SAS writes it (DOLLAR12.2), whether the API gives it as text or in parts. */
function formatText(f: ComputeColumnItem['format']): string | undefined {
  if (!f) return undefined;
  if (typeof f === 'string') return f || undefined;
  if (f.formatString) return f.formatString;
  if (!f.name) return undefined;
  if (/[\d.]$/.test(f.name)) return f.name;
  return `${f.name}${f.width ? f.width : ''}.${f.precision ? f.precision : ''}`;
}

export function computeColumns(libref: string, table: string): Promise<GridColumn[]> {
  return run(async (sid) => {
    const items = await fetchAllPaginated<ComputeColumnItem>(`${dataPath(sid, libref, table)}/columns`, {
      headers: { Accept: 'application/json' },
      pageSize: 1000,
    });
    return items
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((c) => ({
        name: c.name,
        kind: String(c.type ?? '').toUpperCase() === 'CHAR' ? 'char' : 'num',
        length: c.length,
        label: c.label || undefined,
        format: formatText(c.format),
      }));
  });
}

/** The table's own description (rows, columns, label, engine, dates...). */
export function computeTableInfo(libref: string, table: string): Promise<Record<string, unknown>> {
  return run(async (sid) => (await sasViyaClient.get(dataPath(sid, libref, table), { headers: { Accept: 'application/json' } })).data);
}

// --- Jobs, views and rows ---

/** Runs SAS code in the session; rejects with the first ERROR line of the log. */
function submit(sid: string, code: string): Promise<void> {
  return (async () => {
    const r = await sasViyaClient.post(
      `${sess(sid)}/jobs`,
      { code: code.split('\n') },
      { headers: { 'Content-Type': 'application/vnd.sas.compute.job.request+json', Accept: 'application/json' } },
    );
    const jid = r.data.id as string;
    let state = String(r.data.state ?? 'pending');
    for (let i = 0; i < 600 && /pending|running|queued/i.test(state); i += 1) {
      const s = await sasViyaClient.get(`${sess(sid)}/jobs/${encodeURIComponent(jid)}/state`, {
        params: { wait: 5 },
        headers: { Accept: 'text/plain' },
        responseType: 'text',
      });
      state = String(s.data).trim();
    }
    if (state === 'error' || state === 'failed' || state === 'canceled') {
      const log = await sasViyaClient
        .get(`${sess(sid)}/jobs/${encodeURIComponent(jid)}/log`, { params: { limit: 2000 }, headers: { Accept: 'application/json' } })
        .then((l) => (l.data?.items ?? []) as Array<{ line: string }>)
        .catch(() => []);
      const err = log.find((l) => /^ERROR/.test(l.line));
      throw new Error(err ? err.line.replace(/^ERROR( \d+-\d+)?:\s*/, '') : `The SAS code ended with state ${state}.`);
    }
  })();
}

interface View {
  name: string;
  count: number;
}

/** WORK tables made for a (table, filter, sort), keyed by those, the most recently used last. Dropped with the session. */
const views = new Map<string, Promise<View>>();
let viewSeq = 0;
/** Filtered or sorted results kept in WORK; the least recently used one beyond these is deleted. */
const VIEWS_KEPT = 4;

/** Deletes the least recently used results beyond VIEWS_KEPT from WORK. */
function dropOldViews(): void {
  while (views.size > VIEWS_KEPT) {
    const [key, old] = views.entries().next().value as [string, Promise<View>];
    views.delete(key);
    old
      .then((v) => run((sid) => submit(sid, `proc datasets lib=work nolist nowarn; delete ${v.name} ${v.name}C; quit;`), true))
      .catch(() => undefined);
  }
}

const memName = (table: string) => (/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(table) ? table : `'${table.replace(/'/g, "''")}'n`);

const viewKey = (libref: string, table: string, where: string, sort: readonly SortKey[]) =>
  `${libref}\u0000${table}\u0000${where}\u0000${orderByClause(sort)}`;

/** The view a filtered or sorted read pages over, with its row count. */
function viewFor(libref: string, table: string, where: string, sort: readonly SortKey[]): Promise<View> {
  const key = viewKey(libref, table, where, sort);
  let v = views.get(key);
  if (v) {
    // Most recently used last.
    views.delete(key);
    views.set(key, v);
  } else {
    viewSeq += 1;
    const name = `_MSTV${viewSeq}`;
    const order = sort.length > 0 ? ` order by ${orderByClause(sort)}` : '';
    const code = [
      'options validvarname=any validmemname=extend;',
      'proc sql noprint;',
      `create table work.${name} as select * from ${libref}.${memName(table)}${where ? ` where ${where}` : ''}${order};`,
      'quit;',
      // The rows the table got, as PROC SQL counted them.
      `data work.${name}C; n = &sqlobs; run;`,
    ].join('\n');
    v = run(async (sid) => {
      await submit(sid, code);
      const r = await sasViyaClient.get(`${dataPath(sid, 'WORK', `${name}C`)}/rows`, { headers: { Accept: 'application/json' } });
      return { name, count: Number(r.data?.items?.[0]?.cells?.[0] ?? 0) };
    });
    v.catch(() => views.delete(key));
    views.set(key, v);
    dropOldViews();
  }
  return v;
}

/** Runs SAS code in the session (after the calls queued before it). */
export function runCode(code: string): Promise<void> {
  return run((sid) => submit(sid, code));
}

/**
 * Runs SAS code, then reads the tables it made, in one turn of the session
 * (nothing else runs in between, so two of these cannot overwrite each
 * other's WORK tables), after the grid's reads. Each read gives text rows.
 * Rejects without running anything when `signal` was aborted before its turn.
 */
export function runCodeAndRead(
  code: string,
  reads: ReadonlyArray<{ lib: string; table: string; start: number; limit: number; format: boolean }>,
  signal?: AbortSignal,
): Promise<string[][][]> {
  return run(async (sid) => {
    if (signal?.aborted) throw new Error('No longer needed.');
    await submit(sid, code);
    const out: string[][][] = [];
    for (const r of reads) {
      const res = await sasViyaClient.get(`${dataPath(sid, r.lib, r.table)}/rows`, {
        params: { start: r.start, limit: r.limit, format: r.format },
        headers: { Accept: 'application/json' },
      });
      const items = (res.data?.items ?? []) as Array<{ cells: unknown[] }>;
      out.push(items.map((i) => i.cells.map((v) => (v === null || v === undefined ? '' : String(v).trim()))));
    }
    return out;
  }, true);
}

/** Rows of a table as text, formatted or raw. */
export function readRows(libref: string, table: string, start: number, limit: number, format: boolean): Promise<string[][]> {
  return run(async (sid) => {
    const r = await sasViyaClient.get(`${dataPath(sid, libref, table)}/rows`, {
      params: { start, limit, format },
      headers: { Accept: 'application/json' },
    });
    const items = (r.data?.items ?? []) as Array<{ cells: unknown[] }>;
    return items.map((i) => i.cells.map((v) => (v === null || v === undefined ? '' : String(v).trim())));
  });
}

/** Rows the filter leaves. */
export async function computeCount(libref: string, table: string, where: string, sort: readonly SortKey[]): Promise<number> {
  if (!where && sort.length === 0) {
    return run(async (sid) => {
      const r = await sasViyaClient.get(`${dataPath(sid, libref, table)}/rows`, {
        params: { start: 0, limit: 1 },
        headers: { Accept: 'application/json' },
      });
      return Number(r.data?.count ?? 0);
    });
  }
  return (await viewFor(libref, table, where, sort)).count;
}

/**
 * Rows a filter would leave, for the filter editor's preview: only counted,
 * where computeCount stores the rows for the grid to page over (and drops an
 * older result for them). The WHERE clause is the same, so is the number.
 */
export async function computeCountOnly(libref: string, table: string, where: string, signal?: AbortSignal): Promise<number> {
  if (!where) return computeCount(libref, table, '', []);
  const made = views.get(viewKey(libref, table, where, []));
  if (made) return (await made).count;
  const code = [
    'options validvarname=any validmemname=extend;',
    'proc sql noprint;',
    `create table work._MSTCNT as select count(*) as _mst_count from ${libref}.${memName(table)} where ${where};`,
    'quit;',
  ].join('\n');
  const [[row]] = await runCodeAndRead(code, [{ lib: 'WORK', table: '_MSTCNT', start: 0, limit: 1, format: false }], signal);
  return Number(row?.[0] ?? 0);
}

/** Rows `start`..`start + limit - 1` (0-based), formatted, in column order. */
export async function computeRows(
  libref: string,
  table: string,
  opts: { start: number; limit: number; where: string; sort: readonly SortKey[] },
): Promise<string[][]> {
  const cells = await computeCells(libref, table, opts, true);
  return cells.map((row) => row.map((v) => (v === null || v === undefined ? '' : String(v).trim())));
}

/** The same rows unformatted, as stored: numbers as numbers, missing as null. */
export async function computeRawRows(
  libref: string,
  table: string,
  opts: { start: number; limit: number; where: string; sort: readonly SortKey[] },
): Promise<Array<Array<string | number | null>>> {
  const cells = await computeCells(libref, table, opts, false);
  return cells.map((row) => row.map((v) => (v === undefined ? null : (v as string | number | null))));
}

async function computeCells(
  libref: string,
  table: string,
  opts: { start: number; limit: number; where: string; sort: readonly SortKey[] },
  format: boolean,
): Promise<unknown[][]> {
  const plain = !opts.where && opts.sort.length === 0;
  const target = plain ? { lib: libref, table } : { lib: 'WORK', table: (await viewFor(libref, table, opts.where, opts.sort)).name };
  return run(async (sid) => {
    const r = await sasViyaClient.get(`${dataPath(sid, target.lib, target.table)}/rows`, {
      params: { start: opts.start, limit: opts.limit, format },
      headers: { Accept: 'application/json' },
    });
    return ((r.data?.items ?? []) as Array<{ cells: unknown[] }>).map((i) => i.cells);
  });
}

