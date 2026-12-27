// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A library summary for the Tables page: what a caslib or compute library is
 * (type, path, options) and every table in it with its rows, columns, size
 * and last change, plus the totals. CAS reads the caslib's information and
 * the tables list of the data tables service (loaded and not loaded); Compute
 * reads DICTIONARY.LIBNAMES and DICTIONARY.TABLES in the session.
 */

import { paginateCollection } from '../paginate';
import { casAction } from './casViewer';
import { readRows, runCode } from './computeViewer';
import type { LibraryRef } from '../../utils/tables/tableKey';
import { sasString } from '../../utils/tables/where';

export interface LibraryTable {
  name: string;
  /** CAS: loaded into memory now. */
  loaded?: boolean;
  /** Compute: DATA or VIEW. */
  memtype?: string;
  rows?: number;
  columns?: number;
  /** Bytes (CAS: in memory or on disk as the service reports it; Compute: file size). */
  size?: number;
  modified?: Date;
  label?: string;
  source?: string;
}

export interface LibrarySummary {
  facts: Array<[string, string]>;
  tables: LibraryTable[];
  /** Tables beyond what was read (very large libraries). */
  more: number;
  code: string;
}

/** Most tables one summary lists. */
const TABLE_CAP = 20_000;
const SAS_EPOCH_MS = Date.UTC(1960, 0, 1);

const yesNo = (v: unknown) => (v === 1 || v === true || v === '1' ? 'yes' : v === 0 || v === false || v === '0' ? 'no' : String(v));

interface CasResultTable {
  schema?: Array<{ name: string; label?: string }>;
  rows?: unknown[][];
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
  };
}

const CAS_FACTS: Record<string, string> = {
  Type: 'Type',
  Path: 'Path',
  Description: 'Description',
  Subdirs: 'Subdirectories',
  Local: 'Session scope',
  Active: 'Active',
  Personal: 'Personal',
  Hidden: 'Hidden',
  Transient: 'Transient',
};

async function casSummary(lib: Extract<LibraryRef, { provider: 'cas' }>): Promise<LibrarySummary> {
  const facts: Array<[string, string]> = [['Server', lib.server]];
  const source = `cas~fs~${encodeURIComponent(lib.server)}~fs~${encodeURIComponent(lib.caslib)}`;
  // The caslib's facts (a CAS action, which may first start the session) and
  // its tables (REST, a few pages at once once the count is known) are read
  // side by side.
  const [info, page] = await Promise.all([
    casAction(lib.server, 'table.caslibInfo', { caslib: lib.caslib, verbose: true }).catch(() => null),
    paginateCollection<DataTableItem>(`/dataTables/dataSources/${source}/tables`, {
      params: { sortBy: 'name' },
      headers: { Accept: 'application/json' },
      pageSize: 1000,
      maxPages: TABLE_CAP / 1000,
    }),
  ]);
  const t: CasResultTable | undefined = info?.results?.CASLibInfo;
  const row = t?.rows?.[0];
  if (t && row) {
    (t.schema ?? []).forEach((c, i) => {
      const v = row[i];
      if (c.name === 'Name' || v === null || v === undefined || v === '') return;
      const label = CAS_FACTS[c.name] ?? c.label ?? c.name;
      facts.push([label, ['Subdirs', 'Local', 'Active', 'Personal', 'Hidden', 'Transient'].includes(c.name) ? yesNo(v) : String(v)]);
    });
  }
  const tables: LibraryTable[] = page.items.slice(0, TABLE_CAP).map((it) => {
    const a = it.attributes ?? {};
    const when = a.sourceTableLastModified ?? a.time;
    return {
      name: it.name,
      loaded: a.state !== 'unloaded',
      rows: a.rowCount,
      columns: a.columnCount,
      size: a.size,
      modified: when ? new Date(when) : undefined,
      source: a.sourceTableName,
    };
  });
  const total = Math.max(page.total ?? 0, page.items.length);
  const code = [
    'proc cas;',
    `  table.caslibInfo caslib=${sasString(lib.caslib)} verbose=true;`,
    `  table.tableInfo caslib=${sasString(lib.caslib)};`,
    `  table.fileInfo caslib=${sasString(lib.caslib)};`,
    'quit;',
  ].join('\n');
  return { facts, tables, more: Math.max(0, total - tables.length), code };
}

async function computeSummary(lib: Extract<LibraryRef, { provider: 'compute' }>): Promise<LibrarySummary> {
  const name = sasString(lib.libref.toUpperCase());
  const code = [
    'proc sql noprint;',
    `  create table work._MSLN as select engine, path, level, readonly, sysname, sysvalue from dictionary.libnames where libname=${name};`,
    `  create table work._MSLT as select memname, memtype, nobs, nvar, filesize, modate, memlabel from dictionary.tables where libname=${name} order by memname;`,
    'quit;',
  ].join('\n');
  await runCode(`options validvarname=any;\n${code}`);
  const facts: Array<[string, string]> = [['Compute context', lib.contextName]];
  const libRows = await readRows('WORK', '_MSLN', 0, 200, false);
  const seen = new Set<string>();
  const add = (k: string, v: string) => {
    const key = `${k}\u0000${v}`;
    if (!v || seen.has(key)) return;
    seen.add(key);
    facts.push([k, v]);
  };
  libRows.forEach((r, i) => {
    const [engine, path, level, readonly, sysname, sysvalue] = r;
    if (i === 0) {
      add('Engine', engine);
      add('Path', path);
      if (level && level !== '0') add('Concatenation level', level);
      add('Read-only', readonly === 'yes' || readonly === '1' ? 'yes' : readonly === 'no' || readonly === '0' ? 'no' : readonly);
    } else if (path && !facts.some(([k, v]) => k === 'Path' && v === path)) {
      add('Path', path);
    }
    if (sysname) add(sysname, sysvalue);
  });
  const tables: LibraryTable[] = [];
  for (let start = 0; start < TABLE_CAP; start += 1000) {
    const block = await readRows('WORK', '_MSLT', start, 1000, false);
    for (const [memname, memtype, nobs, nvar, filesize, modate, memlabel] of block) {
      const num = (v: string) => (v === '' || v === '.' || !Number.isFinite(Number(v)) ? undefined : Number(v));
      const mod = num(modate);
      tables.push({
        name: memname,
        memtype: memtype || undefined,
        rows: num(nobs),
        columns: num(nvar),
        size: num(filesize),
        modified: mod !== undefined ? new Date(SAS_EPOCH_MS + mod * 1000) : undefined,
        label: memlabel || undefined,
      });
    }
    if (block.length < 1000) break;
  }
  return { facts, tables, more: 0, code };
}

export function librarySummary(lib: LibraryRef): Promise<LibrarySummary> {
  return lib.provider === 'cas' ? casSummary(lib) : computeSummary(lib);
}
