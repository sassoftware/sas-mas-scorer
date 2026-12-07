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
import { casAction } from './casViewer';
import { computeTableInfo, runCode, readRows } from './computeViewer';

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
  const lines = [
    'options validvarname=any validmemname=extend;',
    'proc sql noprint;',
    `  create table work._MSTN as select count(*) as n, sum(missing(${col})) as nmiss, count(distinct ${col}) as d from ${src(t)}${w};`,
    `  create table work._MSTF as select ${col} as value, count(*) as n from ${src(t)}${w} group by ${col} order by calculated n desc;`,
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
  await runCode(code);
  const [nRow] = await readRows('WORK', '_MSTN', 0, 1, false);
  const top = await readRows('WORK', '_MSTF', 0, TOP, true);
  const n = Number(nRow?.[0] ?? 0);
  const nmiss = Number(nRow?.[1] ?? 0);
  const out: ColumnStats = {
    column: c.name, kind: c.kind, where, n: n - nmiss, nmiss, distinct: Number(nRow?.[2] ?? 0), code,
    top: top.map((r) => ({ value: String(r[0] ?? '').trim(), count: Number(r[1] ?? 0) })),
  };
  out.otherCount = Math.max(0, n - out.top.reduce((s, x) => s + x.count, 0));
  if (c.kind === 'num') {
    const [s] = await readRows('WORK', '_MSTS', 0, 1, false);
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
  await runCode(code);
  const [row] = await readRows('WORK', '_MSTP', 0, 1, false);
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

export interface TableDetails {
  sections: Array<{ title: string; items: Array<[string, string]> }>;
  code: string;
}

const kv = (t: CasTable | undefined): Array<[string, string]> => {
  const r = t?.rows?.[0];
  if (!t || !r) return [];
  return (t.schema ?? []).map((s, i) => [s.name, r[i] === null || r[i] === undefined ? '' : String(r[i])] as [string, string]).filter(([, v]) => v !== '');
};

async function casDetails(t: Extract<TableRef, { provider: 'cas' }>): Promise<TableDetails> {
  const info = await casAction(t.server, 'table.tableInfo', { caslib: t.caslib, name: t.name });
  const det = await casAction(t.server, 'table.tableDetails', { caslib: t.caslib, name: t.name });
  const hide = /^(CreateTime|ModTime|AccessTime|SourceModTime)$/;
  return {
    sections: [
      { title: 'Table', items: kv(info?.results?.TableInfo).filter(([k]) => !hide.test(k)) },
      { title: 'Memory and blocks', items: kv(det?.results?.TableDetails) },
    ],
    code: `proc cas;\n  table.tableInfo / caslib=${sasString(t.caslib)} name=${sasString(t.name)};\n  table.tableDetails / caslib=${sasString(t.caslib)} name=${sasString(t.name)};\nquit;`,
  };
}

async function computeDetails(t: Extract<TableRef, { provider: 'compute' }>): Promise<TableDetails> {
  const info = await computeTableInfo(t.libref, t.name);
  const items = Object.entries(info)
    .filter(([k, v]) => k !== 'links' && k !== 'version' && v !== null && v !== '' && typeof v !== 'object')
    .map(([k, v]) => [k, String(v)] as [string, string]);
  return {
    sections: [{ title: 'Table', items }],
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
