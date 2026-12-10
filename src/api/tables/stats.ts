// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Statistics for the Tables page, computed where the data is: CAS actions in
 * the page's CAS session, or PROC MEANS / PROC SQL in the compute session.
 * Every result says which filter it ran on and carries the code it ran, so
 * "Open as SAS code" shows exactly what was done.
 */

import type { TableRef } from '../../utils/tables/tableKey';
import { sasName, sasString, type GridColumn } from '../../utils/tables/where';
import { casAction as casActionNow } from './casViewer';
import { computeTableInfo, runCodeAndRead } from './computeViewer';

export interface ColumnStats {
  column: string;
  kind: 'num' | 'char';
  where: string;
  n: number;
  nmiss: number;
  distinct: number | null;
  min?: number;
  max?: number;
  mean?: number;
  std?: number;
  /** Percentile → value. */
  pctl?: Array<{ p: number; value: number }>;
  /** The most frequent values (formatted), most first; missing included. */
  top: Array<{ value: string; count: number }>;
  /** Rows not in `top`. */
  otherCount?: number;
  code: string;
}

export interface ColumnProfile {
  column: string;
  kind: 'num' | 'char';
  nmiss: number;
  distinct: number | null;
  min?: number;
  max?: number;
  mean?: number;
}

export interface TableProfile {
  rows: number;
  where: string;
  columns: ColumnProfile[];
  /** Columns left out (cap). */
  skipped: number;
  code: string;
}

const PCTLS = [1, 5, 25, 50, 75, 95, 99];
const TOP = 20;
/** Compute profiles count distinct values in one SQL pass; more columns than this are left out. */
const PROFILE_CAP = 60;

interface CasTable {
  schema?: Array<{ name: string }>;
  rows?: unknown[][];
}

const pick = (t: CasTable | undefined, row: unknown[] | undefined, name: string): unknown => {
  const i = (t?.schema ?? []).findIndex((c) => c.name.toLowerCase() === name.toLowerCase());
  return i >= 0 && row ? row[i] : undefined;
};
const num = (v: unknown): number | undefined => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));

/** Statistics, the profile and details wait behind the grid's reads in the session. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const casAction = (server: string, name: string, params: Record<string, unknown>): Promise<any> => casActionNow(server, name, params, { low: true });

const casTableJson = (t: { caslib: string; name: string }, where: string) =>
  JSON.stringify({ caslib: t.caslib, name: t.name, ...(where ? { where } : {}) });

// --- CAS ---

async function casColumnStats(t: Extract<TableRef, { provider: 'cas' }>, c: GridColumn, where: string): Promise<ColumnStats> {
  const table = { caslib: t.caslib, name: t.name, ...(where ? { where } : {}) };
  const calls: string[] = [];
  const out: ColumnStats = { column: c.name, kind: c.kind, where, n: 0, nmiss: 0, distinct: null, top: [], code: '' };

  const d = await casAction(t.server, 'simple.distinct', { table, inputs: [c.name] });
  calls.push(`simple.distinct / table=${casTableJson(t, where)} inputs={"${c.name}"};`);
  const dt: CasTable | undefined = d?.results?.Distinct;
  out.distinct = num(pick(dt, dt?.rows?.[0], 'NDistinct')) ?? null;
  out.nmiss = num(pick(dt, dt?.rows?.[0], 'NMiss')) ?? 0;

  const k = await casAction(t.server, 'simple.topK', { table, inputs: [c.name], topK: TOP, bottomK: 0, order: 'FREQ', includeMissing: true });
  calls.push(`simple.topK / table=${casTableJson(t, where)} inputs={"${c.name}"} topK=${TOP} bottomK=0 order="FREQ" includeMissing=true;`);
  const kt: CasTable | undefined = k?.results?.Topk;
  out.top = (kt?.rows ?? []).map((r) => ({ value: String(pick(kt, r, 'FmtVar') ?? '').trim(), count: num(pick(kt, r, 'Score')) ?? 0 }));
  const misc: CasTable | undefined = k?.results?.TopkMisc;
  out.otherCount = num(pick(misc, misc?.rows?.[0], 'ScoreOther'));

  if (c.kind === 'num') {
    const s = await casAction(t.server, 'simple.summary', { table, inputs: [c.name], subSet: ['N', 'NMISS', 'MIN', 'MAX', 'MEAN', 'STD'] });
    calls.push(`simple.summary / table=${casTableJson(t, where)} inputs={"${c.name}"} subSet={"N","NMISS","MIN","MAX","MEAN","STD"};`);
    const st: CasTable | undefined = s?.results?.Summary;
    const r = st?.rows?.[0];
    out.n = num(pick(st, r, 'N')) ?? 0;
    out.nmiss = num(pick(st, r, 'NMiss')) ?? out.nmiss;
    out.min = num(pick(st, r, 'Min'));
    out.max = num(pick(st, r, 'Max'));
    out.mean = num(pick(st, r, 'Mean'));
    out.std = num(pick(st, r, 'Std'));
    // Loaded every time: cheap, and right after a session was replaced.
    await casAction(t.server, 'builtins.loadActionSet', { actionSet: 'percentile' });
    const p = await casAction(t.server, 'percentile.percentile', { table, inputs: [c.name], values: PCTLS });
    calls.push(`percentile.percentile / table=${casTableJson(t, where)} inputs={"${c.name}"} values={${PCTLS.join(',')}};`);
    const pt: CasTable | undefined = p?.results?.Percentile;
    out.pctl = (pt?.rows ?? []).map((r2) => ({ p: num(pick(pt, r2, 'Pctl')) ?? 0, value: num(pick(pt, r2, 'Value')) ?? NaN }));
  } else {
    const n = await casAction(t.server, 'simple.numRows', { table });
    out.n = (num(n?.results?.numrows) ?? 0) - out.nmiss;
  }
  out.code = ['proc cas;', ...calls.map((x) => `  ${x}`), 'quit;'].join('\n');
  return out;
}

async function casProfile(t: Extract<TableRef, { provider: 'cas' }>, columns: GridColumn[], where: string): Promise<TableProfile> {
  const table = { caslib: t.caslib, name: t.name, ...(where ? { where } : {}) };
  const rowsR = await casAction(t.server, 'simple.numRows', { table });
  const d = await casAction(t.server, 'simple.distinct', { table });
  const dt: CasTable | undefined = d?.results?.Distinct;
  const byName = new Map<string, ColumnProfile>();
  for (const c of columns) byName.set(c.name.toUpperCase(), { column: c.name, kind: c.kind, nmiss: 0, distinct: null });
  for (const r of dt?.rows ?? []) {
    const p = byName.get(String(pick(dt, r, 'Column')).toUpperCase());
    if (!p) continue;
    p.distinct = num(pick(dt, r, 'NDistinct')) ?? null;
    p.nmiss = num(pick(dt, r, 'NMiss')) ?? 0;
  }
  const nums = columns.filter((c) => c.kind === 'num').map((c) => c.name);
  if (nums.length) {
    const s = await casAction(t.server, 'simple.summary', { table, inputs: nums, subSet: ['MIN', 'MAX', 'MEAN'] });
    const st: CasTable | undefined = s?.results?.Summary;
    for (const r of st?.rows ?? []) {
      const p = byName.get(String(pick(st, r, 'Column')).toUpperCase());
      if (!p) continue;
      p.min = num(pick(st, r, 'Min'));
      p.max = num(pick(st, r, 'Max'));
      p.mean = num(pick(st, r, 'Mean'));
    }
  }
  return {
    rows: num(rowsR?.results?.numrows) ?? 0,
    where,
    columns: [...byName.values()],
    skipped: 0,
    code: [
      'proc cas;',
      `  simple.numRows / table=${casTableJson(t, where)};`,
      `  simple.distinct / table=${casTableJson(t, where)};`,
      nums.length ? `  simple.summary / table=${casTableJson(t, where)} inputs={${nums.map((n) => `"${n}"`).join(',')}} subSet={"MIN","MAX","MEAN"};` : '',
      'quit;',
    ].filter(Boolean).join('\n'),
  };
}

// --- Compute ---

const memName = (table: string) => (/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(table) ? table : `'${table.replace(/'/g, "''")}'n`);
const src = (t: Extract<TableRef, { provider: 'compute' }>) => `${t.libref}.${memName(t.name)}`;

async function computeColumnStats(t: Extract<TableRef, { provider: 'compute' }>, c: GridColumn, where: string): Promise<ColumnStats> {
  const col = sasName(c.name);
  const w = where ? ` where ${where}` : '';
  // One pass over the table: the counts come from the GROUP BY result (rows = the sum of the
  // groups, missing = the missing groups, distinct = the other groups), as COUNT(DISTINCT) would
  // read the column a second time. Measured at about half the time on 2M rows.
  const lines = [
    'options validvarname=any validmemname=extend;',
    'proc sql noprint;',
    `  create table work._MSTF as select ${col} as value, count(*) as n from ${src(t)}${w} group by ${col} order by calculated n desc;`,
    '  create table work._MSTN as select coalesce(sum(n), 0) as n, coalesce(sum(case when missing(value) then n else 0 end), 0) as nmiss, coalesce(sum(not missing(value)), 0) as d from work._MSTF;',
    'quit;',
  ];
  if (c.kind === 'num') {
    lines.push(
      `proc means data=${src(t)}${where ? `(where=(${where}))` : ''} noprint;`,
      `  var ${col};`,
      `  output out=work._MSTS n=n nmiss=nmiss min=min max=max mean=mean std=std ${PCTLS.map((p) => `p${p}=p${p}`).join(' ')};`,
      'run;',
    );
  }
  const code = lines.join('\n');
  const [[nRow], top, [s] = []] = await runCodeAndRead(code, [
    { lib: 'WORK', table: '_MSTN', start: 0, limit: 1, format: false },
    { lib: 'WORK', table: '_MSTF', start: 0, limit: TOP, format: true },
    ...(c.kind === 'num' ? [{ lib: 'WORK', table: '_MSTS', start: 0, limit: 1, format: false }] : []),
  ]);
  const n = Number(nRow?.[0] ?? 0);
  const nmiss = Number(nRow?.[1] ?? 0);
  const out: ColumnStats = {
    column: c.name, kind: c.kind, where, n: n - nmiss, nmiss, distinct: Number(nRow?.[2] ?? 0), code,
    top: top.map((r) => ({ value: String(r[0] ?? '').trim(), count: Number(r[1] ?? 0) })),
  };
  out.otherCount = Math.max(0, n - out.top.reduce((s, x) => s + x.count, 0));
  if (c.kind === 'num') {
    // _TYPE_, _FREQ_, n, nmiss, min, max, mean, std, p1...p99
    const v = (i: number) => num(s?.[i]);
    out.min = v(4);
    out.max = v(5);
    out.mean = v(6);
    out.std = v(7);
    out.pctl = PCTLS.map((p, i) => ({ p, value: v(8 + i) ?? NaN }));
  }
  return out;
}

async function computeProfile(t: Extract<TableRef, { provider: 'compute' }>, columns: GridColumn[], where: string): Promise<TableProfile> {
  const used = columns.slice(0, PROFILE_CAP);
  const parts: string[] = ['count(*) as _N'];
  used.forEach((c, i) => {
    const col = sasName(c.name);
    parts.push(`sum(missing(${col})) as M${i}`, `count(distinct ${col}) as D${i}`);
    if (c.kind === 'num') parts.push(`min(${col}) as L${i}`, `max(${col}) as H${i}`, `mean(${col}) as A${i}`);
  });
  const code = [
    'options validvarname=any validmemname=extend;',
    'proc sql noprint;',
    `  create table work._MSTP as select ${parts.join(', ')} from ${src(t)}${where ? ` where ${where}` : ''};`,
    'quit;',
  ].join('\n');
  const [[row]] = await runCodeAndRead(code, [{ lib: 'WORK', table: '_MSTP', start: 0, limit: 1, format: false }]);
  let k = 1;
  const cols: ColumnProfile[] = used.map((c) => {
    const p: ColumnProfile = { column: c.name, kind: c.kind, nmiss: Number(row?.[k] ?? 0), distinct: Number(row?.[k + 1] ?? 0) };
    k += 2;
    if (c.kind === 'num') {
      p.min = num(row?.[k]);
      p.max = num(row?.[k + 1]);
      p.mean = num(row?.[k + 2]);
      k += 3;
    }
    return p;
  });
  return { rows: Number(row?.[0] ?? 0), where, columns: cols, skipped: columns.length - used.length, code };
}

// --- Details ---

/** How a detail's value reads: a count, bytes, a time, yes/no, or text (mono: names, paths, ids). */
export type DetailKind = 'text' | 'mono' | 'count' | 'bytes' | 'when' | 'yesno';

export interface DetailItem {
  label: string;
  value: string | number | boolean | null;
  kind?: DetailKind;
}

export interface DetailSection {
  /** table, memory, file, caslib (CAS), or table (compute). */
  id: string;
  title: string;
  items: DetailItem[];
}

/** A column as CAS reports it (table.columnInfo). */
export interface DetailColumn {
  id: number;
  name: string;
  label: string;
  type: string;
  length: number | null;
  /** The format with its width and decimals, e.g. DATE9. */
  format: string;
}

export interface TableDetails {
  sections: DetailSection[];
  /** CAS only; empty for compute tables. */
  columns: DetailColumn[];
  /** The code that reads the same facts. */
  code: string;
}

/** The rows of a CAS result table as objects. */
const records = (t: CasTable | undefined): Array<Record<string, unknown>> =>
  (t?.rows ?? []).map((r) => Object.fromEntries((t?.schema ?? []).map((s, i) => [s.name, r[i]])));

const has = (v: unknown) => v !== null && v !== undefined && v !== '';

async function casDetails(t: Extract<TableRef, { provider: 'cas' }>): Promise<TableDetails> {
  const opt = (p: Promise<unknown>) => p.catch(() => null) as Promise<{ results?: Record<string, CasTable> } | null>;
  const info = await casAction(t.server, 'table.tableInfo', { caslib: t.caslib, name: t.name });
  const ti = records(info?.results?.TableInfo)[0] ?? {};
  const [det, cols, lib] = await Promise.all([
    opt(casAction(t.server, 'table.tableDetails', { caslib: t.caslib, name: t.name })),
    opt(casAction(t.server, 'table.columnInfo', { table: { caslib: t.caslib, name: t.name } })),
    opt(casAction(t.server, 'table.caslibInfo', { caslib: t.caslib, verbose: true })),
  ]);
  const td = records(det?.results?.TableDetails)[0];
  const cl = records(lib?.results?.CASLibInfo)[0];

  // The file the table was loaded from: its source name, else NAME.sashdat in the caslib.
  const fileLib = has(ti.SourceCaslib) ? String(ti.SourceCaslib) : t.caslib;
  const candidates = [...new Set([has(ti.SourceName) ? String(ti.SourceName) : '', `${t.name}.sashdat`, `${t.name.toLowerCase()}.sashdat`].filter(Boolean))];
  let file: Record<string, unknown> | undefined;
  let filePath = '';
  for (const path of candidates) {
    const r = await opt(casAction(t.server, 'table.fileInfo', { caslib: fileLib, path }));
    const hit = records(r?.results?.FileInfo).find((f) => String(f.Name ?? '').toLowerCase() === path.toLowerCase().split('/').pop());
    if (hit) {
      file = hit;
      filePath = path;
      break;
    }
  }

  const sections: DetailSection[] = [
    {
      id: 'table',
      title: 'Table',
      items: [
        { label: 'Name', value: (ti.Name as string) ?? t.name, kind: 'mono' },
        { label: 'Caslib', value: t.caslib },
        { label: 'Server', value: t.server },
        { label: 'Rows', value: num(ti.Rows) ?? null, kind: 'count' },
        { label: 'Columns', value: num(ti.Columns) ?? null, kind: 'count' },
        { label: 'Indexed columns', value: num(ti.IndexedColumns) ?? null, kind: 'count' },
        { label: 'Encoding', value: has(ti.Encoding) ? `${ti.Encoding}${has(ti.JavaCharSet) ? ` (${ti.JavaCharSet})` : ''}` : null },
        { label: 'Created', value: (ti.CreateTimeFormatted as string) || null, kind: 'when' },
        { label: 'Modified', value: (ti.ModTimeFormatted as string) || null, kind: 'when' },
        { label: 'Last accessed', value: (ti.AccessTimeFormatted as string) || null, kind: 'when' },
        { label: 'Creator', value: (ti.Creator as string) || null },
        { label: 'Last modified by', value: (ti.Modifier as string) || null },
        ...(has(ti.SourceName)
          ? [
              { label: 'Loaded from', value: `${has(ti.SourceCaslib) ? `${ti.SourceCaslib}.` : ''}${ti.SourceName}`, kind: 'mono' as const },
              { label: 'Source modified', value: (ti.SourceModTimeFormatted as string) || null, kind: 'when' as const },
            ]
          : []),
        { label: 'Global (promoted)', value: num(ti.Global) ?? null, kind: 'yesno' },
        { label: 'Repeated', value: num(ti.Repeated) ?? null, kind: 'yesno' },
        { label: 'View', value: num(ti.View) ?? null, kind: 'yesno' },
        { label: 'Multi-part', value: num(ti.MultiPart) ?? null, kind: 'yesno' },
        { label: 'Compressed', value: num(ti.Compressed) ?? null, kind: 'yesno' },
        { label: 'Redistribution policy', value: (ti.TableRedistUpPolicy as string) || null },
      ],
    },
  ];
  if (td) {
    const ratio = num(td.CompressionRatio);
    sections.push({
      id: 'memory',
      title: 'Memory',
      items: [
        { label: 'Location', value: (td.TableLocation as string) || null },
        { label: 'Data size', value: num(td.DataSize) ?? null, kind: 'bytes' },
        { label: 'Variable data size', value: num(td.VardataSize) ?? null, kind: 'bytes' },
        { label: 'Index size', value: num(td.IndexSize) ?? null, kind: 'bytes' },
        { label: 'Blocks (active)', value: has(td.Blocks) ? `${Number(td.Blocks).toLocaleString()}${has(td.Active) ? ` (${Number(td.Active).toLocaleString()})` : ''}` : null },
        { label: 'Mapped memory', value: num(td.MappedMemory) ?? null, kind: 'bytes' },
        { label: 'Unmapped memory', value: num(td.UnmappedMemory) ?? null, kind: 'bytes' },
        { label: 'Allocated memory', value: num(td.AllocatedMemory) ?? null, kind: 'bytes' },
        { label: 'Deleted rows', value: num(td.DeletedRows) ?? null, kind: 'count' },
        ...(num(td.CompressedSize) ? [{ label: 'Compressed size', value: num(td.CompressedSize) ?? null, kind: 'bytes' as const }] : []),
        { label: 'Compression ratio', value: ratio ? ratio.toLocaleString(undefined, { maximumFractionDigits: 2 }) : 'not compressed' },
      ],
    });
  }
  if (file) {
    sections.push({
      id: 'file',
      title: 'Source file',
      items: [
        { label: 'File name', value: (file.Name as string) || filePath, kind: 'mono' },
        ...(fileLib !== t.caslib ? [{ label: 'Caslib', value: fileLib }] : []),
        { label: 'Size', value: num(file.Size) ?? null, kind: 'bytes' },
        { label: 'Modified', value: (file.Time as string) || null, kind: 'when' },
        { label: 'Permission', value: (file.Permission as string) || null, kind: 'mono' },
        { label: 'Owner (uid)', value: has(file.Owner) ? String(file.Owner) : null, kind: 'mono' },
        { label: 'Group (gid)', value: has(file.Group) ? String(file.Group) : null, kind: 'mono' },
        { label: 'Encryption', value: (file.Encryption as string) || null },
      ],
    });
  }
  if (cl) {
    sections.push({
      id: 'caslib',
      title: 'Caslib',
      items: [
        { label: 'Name', value: (cl.Name as string) || t.caslib, kind: 'mono' },
        { label: 'Type', value: (cl.Type as string) || null },
        { label: 'Path', value: (cl.Path as string) || null, kind: 'mono' },
        { label: 'Description', value: (cl.Description as string) || null },
        { label: 'Personal', value: num(cl.Personal) ?? null, kind: 'yesno' },
        { label: 'Hidden', value: num(cl.Hidden) ?? null, kind: 'yesno' },
        { label: 'Transient', value: num(cl.Transient) ?? null, kind: 'yesno' },
        { label: 'Subdirectories', value: num(cl.Subdirs) ?? null, kind: 'yesno' },
      ],
    });
  }

  const columns: DetailColumn[] = records(cols?.results?.ColumnInfo).map((c) => {
    const fmt = has(c.Format) ? `${c.Format}${num(c.FormattedLength) || num(c.NFL) || ''}.${num(c.NFD) || ''}` : '';
    return {
      id: num(c.ID) ?? 0,
      name: String(c.Column ?? ''),
      label: String(c.Label ?? ''),
      type: String(c.Type ?? ''),
      length: num(c.RawLength) ?? null,
      format: fmt,
    };
  });

  const lib0 = sasString(t.caslib);
  const nm = sasString(t.name);
  const code = [
    '/* The facts on the Details tab, read with CAS actions */',
    'proc cas;',
    `  table.tableInfo    / caslib=${lib0} name=${nm};`,
    `  table.tableDetails / caslib=${lib0} name=${nm};`,
    ...(file ? [`  table.fileInfo     / caslib=${sasString(fileLib)} path=${sasString(filePath)};`] : []),
    `  table.columnInfo   / table={caslib=${lib0}, name=${nm}};`,
    `  table.caslibInfo   / caslib=${lib0} verbose=true;`,
    'quit;',
    '',
    '/* The same as a PROC CONTENTS-style listing */',
    'proc casutil;',
    `  contents casdata=${nm} incaslib=${lib0};`,
    'quit;',
  ].join('\n');

  return { sections, columns, code };
}

async function computeDetails(t: Extract<TableRef, { provider: 'compute' }>): Promise<TableDetails> {
  const info = await computeTableInfo(t.libref, t.name);
  const items = Object.entries(info)
    .filter(([k, v]) => k !== 'links' && k !== 'version' && v !== null && v !== '' && typeof v !== 'object')
    .map(([k, v]) => ({ label: k, value: String(v) }));
  return {
    sections: [{ id: 'table', title: 'Table', items }],
    columns: [],
    code: `proc contents data=${src(t)} varnum;\nrun;`,
  };
}

// --- Entry points ---

export function columnStats(t: TableRef, c: GridColumn, where: string): Promise<ColumnStats> {
  return t.provider === 'cas' ? casColumnStats(t, c, where) : computeColumnStats(t, c, where);
}

export function tableProfile(t: TableRef, columns: GridColumn[], where: string): Promise<TableProfile> {
  return t.provider === 'cas' ? casProfile(t, columns, where) : computeProfile(t, columns, where);
}

export function tableDetails(t: TableRef): Promise<TableDetails> {
  return t.provider === 'cas' ? casDetails(t) : computeDetails(t);
}
