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
 * Sorting and filtering with a total go through a WORK view made with PROC
 * SQL: the rows API's `sortBy` is not a data sort, and its `where` returns no
 * count.
 */

import { sasViyaClient } from '../client';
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
let queue: Promise<unknown> = Promise.resolve();
let pending = 0;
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

/** Runs `work` with the session id, after the calls queued before it; one quiet restart if the session has ended. */
function run<T>(work: (sid: string) => Promise<T>): Promise<T> {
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
  const go = () => attempt(true);
  const next = queue.then(go, go).finally(() => {
    pending -= 1;
    if (pending === 0 && status.state === 'busy') setStatus({ state: 'ready' });
  });
  queue = next.catch(() => undefined);
  return next;
}

/** Ends the session (sign-out, connection switch, context change). */
export function endComputeSession(): void {
  const s = sessionId;
  sessionId = null;
  views.clear();
  if (s) s.then((id) => sasViyaClient.delete(`/compute/sessions/${encodeURIComponent(id)}`)).catch(() => undefined);
  setStatus({ state: 'off', message: undefined });
}

registerViewCache('tablesComputeSession', endComputeSession);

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

/** WORK views made for a (table, filter, sort), keyed by those. Dropped with the session. */
const views = new Map<string, Promise<View>>();
let viewSeq = 0;

const memName = (table: string) => (/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(table) ? table : `'${table.replace(/'/g, "''")}'n`);

/** The view a filtered or sorted read pages over, with its row count. */
function viewFor(libref: string, table: string, where: string, sort: readonly SortKey[]): Promise<View> {
  const key = `${libref}\u0000${table}\u0000${where}\u0000${orderByClause(sort)}`;
  let v = views.get(key);
  if (!v) {
    viewSeq += 1;
    const name = `_MSTV${viewSeq}`;
    const order = sort.length > 0 ? ` order by ${orderByClause(sort)}` : '';
    const code = [
      'options validvarname=any validmemname=extend;',
      'proc sql noprint;',
      `create view work.${name} as select * from ${libref}.${memName(table)}${where ? ` where ${where}` : ''}${order};`,
      `create table work.${name}C as select count(*) as n from work.${name};`,
      'quit;',
    ].join('\n');
    v = run(async (sid) => {
      await submit(sid, code);
      const r = await sasViyaClient.get(`${dataPath(sid, 'WORK', `${name}C`)}/rows`, { headers: { Accept: 'application/json' } });
      return { name, count: Number(r.data?.items?.[0]?.cells?.[0] ?? 0) };
    });
    v.catch(() => views.delete(key));
    views.set(key, v);
  }
  return v;
}

/** Runs SAS code in the session (after the calls queued before it). */
export function runCode(code: string): Promise<void> {
  return run((sid) => submit(sid, code));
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

