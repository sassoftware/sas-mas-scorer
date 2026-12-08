// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The Data tab's filters as plain data. Each filter is a column, a condition
 * and its values; together they become one SAS WHERE clause, which is all the
 * server sees. Simple WHERE clauses read back into filters, so the chips and
 * "Edit as WHERE" stay one model; anything else is kept whole as one Custom
 * WHERE filter. Nothing here evaluates a WHERE clause: the server does, and
 * the row counts come from it.
 *
 * Values are kept as text: numbers as written, dates as yyyy-mm-dd and
 * datetimes as yyyy-mm-dd or yyyy-mm-ddThh:mm:ss. Dates are written as SAS
 * date literals ('18NOV2001'd), datetimes as datetime literals.
 */

import { sasName, sasString, type GridColumn, type QuickFilter } from './where';

export type ValueKind = 'text' | 'number' | 'date' | 'datetime';

export type FilterOp =
  | 'is' | 'isnot' | 'contains' | 'starts' | 'ends' | 'oneof'
  | 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge' | 'between'
  | 'on' | 'noton' | 'before' | 'after' | 'range'
  | 'missing' | 'notmissing';

export type QuickRange = 'last7' | 'last30' | 'thismonth' | 'thisyear';

export interface FilterItem {
  id: number;
  /** The column; empty for a Custom WHERE filter. */
  column: string;
  op: FilterOp | 'custom';
  values: string[];
  /** Text conditions only: compare in upper case. */
  ignoreCase?: boolean;
  /** For `range`: which quick range the dates came from. */
  range?: QuickRange;
  /** The WHERE text of a Custom WHERE filter. */
  custom?: string;
}

export type FilterDraft = Omit<FilterItem, 'id'>;

export interface FilterState {
  /** Rows must match every filter (all) or at least one (any). */
  mode: 'all' | 'any';
  items: FilterItem[];
}

export const EMPTY_FILTER: FilterState = { mode: 'all', items: [] };

// --- Column kinds ---

const DATETIME_FORMATS = /^(DATETIME|DATEAMPM|DT[A-Z]+|[BE]8601D[TZ]|IS8601D[TZ]|ND8601D[TZ]|NLDATM[A-Z]*|MDYAMPM|YMDDTTM)$/;
const DATE_FORMATS = new RegExp(
  '^(DATE|DAY|DDMMYY[BCDNPS]?|MMDDYY[BCDNPS]?|YYMMDD[BCDNPS]?|YYMM[CDNPS]?|MMYY[CDNPS]?|YYQR?[CDNPS]?|YYMON|MONYY|MONNAME|MONTH|YEAR|QTRR?|' +
    'WEEKDATE|WEEKDATX|WEEKDAY|WEEK[UVW]|WORDDATE|WORDDATX|JULDAY|JULIAN|DOWNAME|[BE]8601DA|IS8601DA|ND8601DA|NLDATE[A-Z]*|EURDF[A-Z]+|MINGUO|NENGO|HDATE|HEBDATE|PDJULG|PDJULI)$',
);

/** The name of a SAS format without its width and decimals: "YYMMDD10." → "YYMMDD". */
export function formatName(format?: string): string {
  return (format ?? '').trim().toUpperCase().replace(/\d*\.?\d*$/, '');
}

/** How a column's values are compared: numbers under a date or datetime format are dates or datetimes. */
export function kindOf(c: Pick<GridColumn, 'kind' | 'format'>): ValueKind {
  if (c.kind === 'char') return 'text';
  const f = formatName(c.format);
  if (DATETIME_FORMATS.test(f)) return 'datetime';
  if (DATE_FORMATS.test(f)) return 'date';
  return 'number';
}

export const KIND_LABEL: Record<ValueKind, string> = { text: 'Text', number: 'Number', date: 'Date', datetime: 'Date and time' };

// --- Conditions ---

export interface OpChoice {
  op: FilterOp;
  label: string;
}

const MISSING_OPS: OpChoice[] = [
  { op: 'missing', label: 'is missing' },
  { op: 'notmissing', label: 'is not missing' },
];

export const OPS: Record<'text' | 'number' | 'date', OpChoice[]> = {
  text: [
    { op: 'is', label: 'is' },
    { op: 'isnot', label: 'is not' },
    { op: 'contains', label: 'contains' },
    { op: 'starts', label: 'starts with' },
    { op: 'ends', label: 'ends with' },
    { op: 'oneof', label: 'is one of' },
    ...MISSING_OPS,
  ],
  number: [
    { op: 'eq', label: '=' },
    { op: 'ne', label: '≠' },
    { op: 'lt', label: '<' },
    { op: 'le', label: '≤' },
    { op: 'gt', label: '>' },
    { op: 'ge', label: '≥' },
    { op: 'between', label: 'between' },
    ...MISSING_OPS,
  ],
  date: [
    { op: 'on', label: 'on' },
    { op: 'noton', label: 'not on' },
    { op: 'before', label: 'before' },
    { op: 'after', label: 'after' },
    { op: 'between', label: 'between' },
    { op: 'range', label: 'in a quick range' },
    ...MISSING_OPS,
  ],
};

export const opsFor = (kind: ValueKind): OpChoice[] => OPS[kind === 'datetime' ? 'date' : kind];

export const opLabel = (kind: ValueKind, op: FilterOp): string => opsFor(kind).find((o) => o.op === op)?.label ?? op;

/** Conditions that take no value. */
export const takesNoValue = (op: FilterItem['op']): boolean => op === 'missing' || op === 'notmissing';

/** Text conditions that can ignore case. */
export const canIgnoreCase = (op: FilterItem['op']): boolean => op === 'is' || op === 'isnot' || op === 'contains' || op === 'starts' || op === 'ends';

export const QUICK_RANGES: Array<{ id: QuickRange; label: string }> = [
  { id: 'last7', label: 'the last 7 days' },
  { id: 'last30', label: 'the last 30 days' },
  { id: 'thismonth', label: 'this month' },
  { id: 'thisyear', label: 'this year' },
];

// --- Dates ---

const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 1 January 1960, day 0 of SAS dates and second 0 of SAS datetimes. */
const SAS_EPOCH = Date.UTC(1960, 0, 1);
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?$/;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

interface DateParts {
  y: number;
  m: number;
  d: number;
  /** hh:mm:ss, when the value has a time. */
  time?: string;
}

function partsOf(iso: string): DateParts | null {
  const m = ISO.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  if (m[4] === undefined) return { y, m: mo, d };
  const sec = m[6] ?? '00';
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(sec) >= 60) return null;
  return { y, m: mo, d, time: `${m[4]}:${m[5]}:${sec.includes('.') ? sec : pad(Number(sec))}` };
}

/** A date (yyyy-mm-dd) or datetime (yyyy-mm-ddThh:mm[:ss]) that can be written as a SAS literal. */
export const isIsoValue = (s: string): boolean => partsOf(s) !== null;
export const hasTime = (s: string): boolean => partsOf(s)?.time !== undefined;

/** A SAS date (days since 1960) as yyyy-mm-dd. */
export function isoFromSasDate(n: number): string {
  return new Date(SAS_EPOCH + Math.floor(n) * 864e5).toISOString().slice(0, 10);
}

/** A SAS datetime (seconds since 1960) as yyyy-mm-ddThh:mm:ss, with fractions of a second when it has them. */
export function isoFromSasDatetime(n: number): string {
  const whole = Math.floor(n);
  const base = new Date(SAS_EPOCH + whole * 1000).toISOString().slice(0, 19);
  const frac = Math.round((n - whole) * 1000);
  return frac ? `${base}.${pad(frac, 3).replace(/0+$/, '')}` : base;
}

/** yyyy-mm-dd → '18NOV2001'd. */
export function dateLiteral(iso: string): string {
  const p = partsOf(iso);
  if (!p) return '';
  return `'${pad(p.d)}${MON[p.m - 1]}${p.y}'d`;
}

/** yyyy-mm-dd[Thh:mm:ss] → '18NOV2001:13:06:57'dt; a value without a time takes `time`. */
export function datetimeLiteral(iso: string, time = '00:00:00'): string {
  const p = partsOf(iso);
  if (!p) return '';
  return `'${pad(p.d)}${MON[p.m - 1]}${p.y}:${p.time ?? time}'dt`;
}

/** The text of a date or datetime literal ('18NOV2001', '18NOV2001:13:06:57') as an ISO value, or null. */
function literalToIso(text: string, withTime: boolean): string | null {
  const m = /^\s*(\d{1,2})([A-Za-z]{3})(\d{4})(?:[:\s](\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?\s*$/.exec(text);
  if (!m) return null;
  const mo = MON.indexOf(m[2].toUpperCase());
  if (mo < 0) return null;
  const day = `${m[3]}-${pad(mo + 1)}-${pad(Number(m[1]))}`;
  if (!withTime) return m[4] === undefined && partsOf(day) ? day : null;
  const sec = m[6] ?? '00';
  const iso = `${day}T${pad(Number(m[4] ?? 0))}:${m[5] ?? '00'}:${sec.includes('.') ? sec : pad(Number(sec))}`;
  return partsOf(iso) ? iso : null;
}

/**
 * A shown date or datetime (as a format writes it) read back as an ISO
 * value, for the common forms only: 2001-11-18, 18NOV2001, 18NOV2001:13:06:57,
 * 2001-11-18 13:06:57. Anything else is null, never guessed.
 */
export function isoFromShown(text: string, kind: 'date' | 'datetime'): string | null {
  const t = text.trim();
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/.exec(t);
  if (iso) {
    const v = kind === 'date' ? (iso[2] ? null : iso[1]) : iso[2] ? `${iso[1]}T${iso[2]}` : iso[1];
    return v && partsOf(v) ? v : null;
  }
  return literalToIso(t, kind === 'datetime' && /:/.test(t)) ?? (kind === 'datetime' ? literalToIso(t, false) : null);
}

/** yyyy-mm-dd[Thh:mm:ss] → "18 Nov 2001" or "18 Nov 2001 13:06:57". */
export function formatDay(iso: string): string {
  const p = partsOf(iso);
  if (!p) return iso;
  return `${p.d} ${MON_SHORT[p.m - 1]} ${p.y}${p.time ? ` ${p.time}` : ''}`;
}

const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function addDays(iso: string, n: number): string {
  const p = partsOf(iso)!;
  return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
}

/** The first and last day of a quick range, ending today (the browser's date). */
export function rangeDates(r: QuickRange, today: Date = new Date()): [string, string] {
  const end = isoDay(today);
  switch (r) {
    case 'last7': return [addDays(end, -6), end];
    case 'last30': return [addDays(end, -29), end];
    case 'thismonth': return [`${end.slice(0, 7)}-01`, end];
    case 'thisyear': return [`${end.slice(0, 4)}-01-01`, end];
  }
}

// --- Filters → WHERE ---

const findColumn = (columns: readonly GridColumn[], name: string) => {
  const u = name.toUpperCase();
  return columns.find((c) => c.name.toUpperCase() === u);
};

const numText = (s: string | undefined): string => {
  const t = (s ?? '').trim();
  return t !== '' && Number.isFinite(Number(t)) ? String(Number(t)) : '';
};

/** One filter as a WHERE term; empty when it is not complete. */
export function itemWhere(it: FilterDraft, columns: readonly GridColumn[]): string {
  if (it.op === 'custom') return (it.custom ?? '').trim();
  const c = findColumn(columns, it.column);
  const n = sasName(c?.name ?? it.column);
  if (it.op === 'missing') return `missing(${n})`;
  if (it.op === 'notmissing') return `not missing(${n})`;
  const kind = c ? kindOf(c) : 'text';
  const v = it.values;
  if (kind === 'text') {
    const up = !!it.ignoreCase && canIgnoreCase(it.op);
    const lhs = up ? `upcase(${n})` : n;
    const lit = (s: string) => (up ? `upcase(${sasString(s)})` : sasString(s));
    const v0 = v[0] ?? '';
    switch (it.op) {
      case 'is': return `${lhs} = ${lit(v0)}`;
      case 'isnot': return `${lhs} ne ${lit(v0)}`;
      case 'contains': return v0 === '' ? '' : `${lhs} contains ${lit(v0)}`;
      case 'starts':
      case 'ends': {
        if (v0 === '') return '';
        const special = /[%_]/.test(v0);
        const body = special ? v0.replace(/[\\%_]/g, '\\$&') : v0;
        const pattern = it.op === 'starts' ? `${body}%` : `%${body}`;
        return `${lhs} like ${sasString(up ? pattern.toUpperCase() : pattern)}${special ? " escape '\\'" : ''}`;
      }
      case 'oneof': return v.length ? `${n} in (${v.map(sasString).join(', ')})` : '';
      default: return '';
    }
  }
  if (kind === 'number') {
    const a = numText(v[0]);
    const b = numText(v[1]);
    if (!a) return '';
    const sym: Partial<Record<FilterOp, string>> = { eq: '=', ne: 'ne', lt: '<', le: '<=', gt: '>', ge: '>=' };
    if (it.op === 'between') return b ? `${n} between ${a} and ${b}` : '';
    return sym[it.op] ? `${n} ${sym[it.op]} ${a}` : '';
  }
  // Dates and datetimes. A datetime filter on a whole day covers it from 00:00:00 to 23:59:59.
  const dt = kind === 'datetime';
  const lit = (iso: string | undefined, end = false) => (!iso ? '' : dt ? datetimeLiteral(iso, end ? '23:59:59' : '00:00:00') : dateLiteral(iso));
  const v0 = v[0];
  const a = lit(v0);
  if (!a) return '';
  const wholeDay = dt && !hasTime(v0);
  switch (it.op) {
    case 'on': return wholeDay ? `${n} between ${a} and ${lit(v0, true)}` : `${n} = ${a}`;
    case 'noton': return wholeDay ? `not (${n} between ${a} and ${lit(v0, true)})` : `${n} ne ${a}`;
    case 'before': return `${n} < ${a}`;
    case 'after': return `${n} > ${lit(v0, true)}`;
    case 'between':
    case 'range': {
      const b = lit(v[1], true);
      return b ? `${n} between ${a} and ${b}` : '';
    }
    default: return '';
  }
}

/** The filters as one WHERE clause: joined with AND (all) or OR (any); a Custom WHERE among others is put in brackets. */
export function whereOf(state: FilterState, columns: readonly GridColumn[]): string {
  const parts = state.items.map((it) => ({ it, w: itemWhere(it, columns) })).filter((p) => p.w);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].w;
  return parts.map((p) => (p.it.op === 'custom' ? `(${p.w})` : p.w)).join(state.mode === 'any' ? ' or ' : ' and ');
}

// --- Filters → words ---

const quote = (s: string) => `“${s}”`;

function valueText(kind: ValueKind, s: string): string {
  if (kind === 'date' || kind === 'datetime') return formatDay(s);
  if (kind === 'number') {
    const x = Number(s);
    return Number.isFinite(x) ? x.toLocaleString(undefined, { maximumFractionDigits: 10 }) : s;
  }
  return s === '' ? '(blank)' : s;
}

/** A filter in words, for its chip: "COUNTRY is one of Germany, France". */
export function itemText(it: FilterDraft, columns: readonly GridColumn[], maxValues = 3): string {
  if (it.op === 'custom') {
    const t = (it.custom ?? '').replace(/\s+/g, ' ').trim();
    return `Custom WHERE: ${t.length > 60 ? `${t.slice(0, 57)}…` : t}`;
  }
  const c = findColumn(columns, it.column);
  const name = c?.name ?? it.column;
  const kind = c ? kindOf(c) : 'text';
  const op = opLabel(kind, it.op);
  if (takesNoValue(it.op)) return `${name} ${op}`;
  const f = (s: string) => valueText(kind, s);
  const ci = it.ignoreCase && canIgnoreCase(it.op) ? ' (any case)' : '';
  const v = it.values;
  switch (it.op) {
    case 'oneof': {
      const shown = v.slice(0, maxValues).map(f).join(', ');
      return `${name} is one of ${shown}${v.length > maxValues ? ` and ${v.length - maxValues} more` : ''}`;
    }
    case 'between': return `${name} between ${f(v[0] ?? '')} and ${f(v[1] ?? '')}`;
    case 'range': {
      const label = QUICK_RANGES.find((r) => r.id === it.range)?.label ?? 'a range';
      return `${name} in ${label} (${f(v[0] ?? '')} – ${f(v[1] ?? '')})`;
    }
    case 'contains':
    case 'starts':
    case 'ends':
      return `${name} ${op} ${quote(v[0] ?? '')}${ci}`;
    default:
      return `${name} ${op} ${f(v[0] ?? '')}${ci}`;
  }
}

// --- Other filters → filters ---

/** A quick filter (from the statistics panel) as a filter. Null when its value cannot be compared safely. */
export function fromQuickFilter(f: QuickFilter, columns: readonly GridColumn[]): FilterDraft | null {
  switch (f.kind) {
    case 'missing': return { column: f.column, op: f.missing ? 'missing' : 'notmissing', values: [] };
    case 'contains': return { column: f.column, op: 'contains', values: [f.text], ignoreCase: true };
    case 'range':
      if (f.min !== undefined && f.max !== undefined) return { column: f.column, op: 'between', values: [String(f.min), String(f.max)] };
      if (f.min !== undefined) return { column: f.column, op: 'ge', values: [String(f.min)] };
      if (f.max !== undefined) return { column: f.column, op: 'le', values: [String(f.max)] };
      return null;
    case 'equals': {
      const c = findColumn(columns, f.column);
      return c ? valueFilter(c, f.value, undefined, false) : null;
    }
  }
}

/**
 * "Only this value" or "Exclude this value" for a cell: from its stored
 * value when known (numbers, SAS dates and datetimes as stored), else from
 * the text shown. Null when a shown number or date cannot be read back
 * exactly (a formatted value such as "$1,234.00").
 */
export function valueFilter(c: GridColumn, shown: string, raw: string | number | null | undefined, exclude: boolean): FilterDraft | null {
  const kind = kindOf(c);
  const column = c.name;
  if (kind === 'text') {
    const v = typeof raw === 'string' ? raw.replace(/\s+$/, '') : shown;
    return { column, op: exclude ? 'isnot' : 'is', values: [v] };
  }
  if (kind === 'number') {
    const v = typeof raw === 'number' ? String(raw) : numText(shown);
    return v ? { column, op: exclude ? 'ne' : 'eq', values: [v] } : null;
  }
  const iso = typeof raw === 'number'
    ? kind === 'date' ? isoFromSasDate(raw) : isoFromSasDatetime(raw)
    : isoFromShown(typeof raw === 'string' ? raw : shown, kind);
  return iso ? { column, op: exclude ? 'noton' : 'on', values: [iso] } : null;
}

// --- WHERE → filters ---

type Tok =
  | { t: 'str'; v: string; sfx: string }
  | { t: 'num'; v: number }
  | { t: 'op'; v: string }
  | { t: 'id'; v: string };

const TOKEN = /\s*(?:('(?:[^']|'')*'|"(?:[^"]|"")*")(dt|d|t|n)?(?![A-Za-z0-9_])|(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|(\^=|~=|¬=|<>|!=|<=|>=|=:|=|<|>|\(|\)|,|\?|-)|([A-Za-z_][A-Za-z0-9_]*))/y;

function tokens(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    if (/^\s*$/.test(s.slice(i))) break;
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(s);
    if (!m) throw new Error('unreadable');
    i = TOKEN.lastIndex;
    if (m[1]) {
      const q = m[1][0];
      out.push({ t: 'str', v: m[1].slice(1, -1).split(q + q).join(q), sfx: (m[2] ?? '').toLowerCase() });
    } else if (m[3]) out.push({ t: 'num', v: Number(m[3]) });
    else if (m[4]) out.push({ t: 'op', v: m[4] });
    else out.push({ t: 'id', v: m[5].toUpperCase() });
  }
  return out;
}

type Lit = { t: 'str'; v: string; up: boolean } | { t: 'num'; v: number } | { t: 'd' | 'dt'; v: string };
type Cmp = 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge';
type Node =
  | { k: 'and'; items: Node[] }
  | { k: 'or'; items: Node[] }
  | { k: 'not'; e: Node }
  | { k: 'missing'; col: string }
  | { k: 'cmp'; col: string; up: boolean; op: Cmp; val: Lit }
  | { k: 'in'; col: string; up: boolean; vals: Lit[] }
  | { k: 'between'; col: string; up: boolean; lo: Lit; hi: Lit }
  | { k: 'contains'; col: string; up: boolean; val: Lit }
  | { k: 'like'; col: string; up: boolean; val: Lit; esc?: string };

const CMP: Record<string, Cmp> = {
  '=': 'eq', EQ: 'eq', '^=': 'ne', '~=': 'ne', '¬=': 'ne', '<>': 'ne', '!=': 'ne', NE: 'ne',
  '<': 'lt', LT: 'lt', '<=': 'le', LE: 'le', '>': 'gt', GT: 'gt', '>=': 'ge', GE: 'ge',
};

function parse(text: string, columns: readonly GridColumn[]): Node | null {
  const tk = tokens(text);
  if (!tk.length) return null;
  let p = 0;
  const isWord = (v: string, at = p) => tk[at]?.t === 'id' && tk[at].v === v;
  const isOp = (v: string, at = p) => tk[at]?.t === 'op' && tk[at].v === v;
  const fail = (): never => {
    throw new Error('not simple');
  };
  const needOp = (v: string) => (isOp(v) ? (p += 1) : fail());
  const needWord = (v: string) => (isWord(v) ? (p += 1) : fail());
  const column = (): string => {
    const t = tk[p];
    let name: string | null = null;
    if (t?.t === 'id') name = t.v;
    else if (t?.t === 'str' && t.sfx === 'n') name = t.v;
    if (name === null) return fail();
    p += 1;
    const c = findColumn(columns, name);
    return c ? c.name : fail();
  };
  const lhs = (): { col: string; up: boolean } => {
    if (isWord('UPCASE') && isOp('(', p + 1)) {
      p += 2;
      const col = column();
      needOp(')');
      return { col, up: true };
    }
    return { col: column(), up: false };
  };
  const lit = (): Lit => {
    if (isWord('UPCASE') && isOp('(', p + 1)) {
      p += 2;
      const t = tk[p];
      if (t?.t !== 'str' || t.sfx) return fail();
      p += 1;
      needOp(')');
      return { t: 'str', v: t.v, up: true };
    }
    let neg = false;
    if (isOp('-')) {
      neg = true;
      p += 1;
    }
    const t = tk[p];
    p += 1;
    if (t?.t === 'num') return { t: 'num', v: neg ? -t.v : t.v };
    if (neg || t?.t !== 'str') return fail();
    if (t.sfx === '') return { t: 'str', v: t.v, up: false };
    if (t.sfx === 'd') return { t: 'd', v: literalToIso(t.v, false) ?? fail() };
    if (t.sfx === 'dt') return { t: 'dt', v: literalToIso(t.v, true) ?? fail() };
    return fail();
  };
  const factor = (): Node => {
    if (isWord('NOT')) {
      p += 1;
      return { k: 'not', e: factor() };
    }
    if (isOp('(')) {
      p += 1;
      const e = expr();
      needOp(')');
      return e;
    }
    if (isWord('MISSING') && isOp('(', p + 1)) {
      p += 2;
      const col = column();
      needOp(')');
      return { k: 'missing', col };
    }
    const { col, up } = lhs();
    if (isWord('IS')) {
      p += 1;
      const neg = isWord('NOT') ? ((p += 1), true) : false;
      if (!isWord('MISSING') && !isWord('NULL')) return fail();
      p += 1;
      if (up) return fail();
      const node: Node = { k: 'missing', col };
      return neg ? { k: 'not', e: node } : node;
    }
    const neg = isWord('NOT') ? ((p += 1), true) : false;
    let node: Node | null = null;
    if (isWord('IN')) {
      p += 1;
      needOp('(');
      const vals = [lit()];
      while (isOp(',')) {
        p += 1;
        vals.push(lit());
      }
      needOp(')');
      node = { k: 'in', col, up, vals };
    } else if (isWord('BETWEEN')) {
      p += 1;
      const lo = lit();
      needWord('AND');
      node = { k: 'between', col, up, lo, hi: lit() };
    } else if (isWord('CONTAINS') || isOp('?')) {
      p += 1;
      node = { k: 'contains', col, up, val: lit() };
    } else if (isWord('LIKE')) {
      p += 1;
      const val = lit();
      let esc: string | undefined;
      if (isWord('ESCAPE')) {
        p += 1;
        const e = tk[p];
        if (e?.t !== 'str' || e.sfx || e.v.length !== 1) return fail();
        esc = e.v;
        p += 1;
      }
      node = { k: 'like', col, up, val, esc };
    }
    if (node) return neg ? { k: 'not', e: node } : node;
    if (neg) return fail();
    const o = tk[p];
    const op = o && (o.t === 'op' || o.t === 'id') ? CMP[o.v] : undefined;
    if (!op) return fail();
    p += 1;
    return { k: 'cmp', col, up, op, val: lit() };
  };
  const term = (): Node => {
    const items = [factor()];
    while (isWord('AND')) {
      p += 1;
      items.push(factor());
    }
    return items.length > 1 ? { k: 'and', items } : items[0];
  };
  const expr = (): Node => {
    const items = [term()];
    while (isWord('OR')) {
      p += 1;
      items.push(term());
    }
    return items.length > 1 ? { k: 'or', items } : items[0];
  };
  const ast = expr();
  if (p < tk.length) fail();
  return ast;
}

/** A LIKE pattern as starts / ends / contains with its text, when it is one of those. */
function likeParts(pattern: string, esc?: string): { op: 'starts' | 'ends' | 'contains'; text: string } | null {
  const chars: Array<{ c: string; wild: boolean }> = [];
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (esc && ch === esc && i + 1 < pattern.length) {
      chars.push({ c: pattern[i + 1], wild: false });
      i += 1;
    } else chars.push({ c: ch, wild: ch === '%' || ch === '_' });
  }
  const lead = chars[0]?.wild && chars[0].c === '%';
  const trail = chars.length > 1 && chars[chars.length - 1].wild && chars[chars.length - 1].c === '%';
  const inner = chars.slice(lead ? 1 : 0, trail ? -1 : undefined);
  if (inner.length === 0 || inner.some((x) => x.wild)) return null;
  const text = inner.map((x) => x.c).join('');
  if (lead && trail) return { op: 'contains', text };
  if (trail) return { op: 'starts', text };
  if (lead) return { op: 'ends', text };
  return null;
}

const timeOf = (iso: string) => partsOf(iso)?.time;
const dayOf = (iso: string) => iso.slice(0, 10);

function nodeToItem(n: Node, columns: readonly GridColumn[]): FilterDraft | null {
  if (n.k === 'and' || n.k === 'or') return null;
  if (n.k === 'not') {
    const e = n.e;
    if (e.k === 'missing') return { column: e.col, op: 'notmissing', values: [] };
    if (e.k === 'between') {
      const inner = nodeToItem(e, columns);
      return inner && inner.op === 'on' ? { ...inner, op: 'noton' } : null;
    }
    return null;
  }
  if (n.k === 'missing') return { column: n.col, op: 'missing', values: [] };
  const c = findColumn(columns, n.col);
  if (!c) return null;
  const kind = kindOf(c);
  const column = c.name;

  if (kind === 'text') {
    const str = (l: Lit) => (l.t === 'str' && (n.up || !l.up) ? l.v : null);
    if (n.k === 'cmp') {
      const v = str(n.val);
      const op = n.op === 'eq' ? 'is' : n.op === 'ne' ? 'isnot' : null;
      return v !== null && op ? { column, op, values: [v], ...(n.up ? { ignoreCase: true } : {}) } : null;
    }
    if (n.k === 'in') {
      if (n.up) return null;
      const vs = n.vals.map((l) => (l.t === 'str' && !l.up ? l.v : null));
      return vs.every((x): x is string => x !== null) ? { column, op: 'oneof', values: vs } : null;
    }
    if (n.k === 'contains') {
      const v = str(n.val);
      return v !== null ? { column, op: 'contains', values: [v], ...(n.up ? { ignoreCase: true } : {}) } : null;
    }
    if (n.k === 'like') {
      if (n.val.t !== 'str' || n.val.up) return null;
      const lp = likeParts(n.val.v, n.esc);
      return lp ? { column, op: lp.op, values: [lp.text], ...(n.up ? { ignoreCase: true } : {}) } : null;
    }
    return null;
  }
  if (n.up) return null;

  if (kind === 'number') {
    const num = (l: Lit) => (l.t === 'num' ? String(l.v) : null);
    if (n.k === 'cmp') {
      const v = num(n.val);
      return v !== null ? { column, op: n.op, values: [v] } : null;
    }
    if (n.k === 'between') {
      const a = num(n.lo);
      const b = num(n.hi);
      return a !== null && b !== null ? { column, op: 'between', values: [a, b] } : null;
    }
    return null;
  }

  // Dates: date literals or day numbers. Datetimes: datetime literals or seconds.
  const iso = (l: Lit): string | null => {
    if (kind === 'date') return l.t === 'd' ? l.v : l.t === 'num' ? isoFromSasDate(l.v) : null;
    return l.t === 'dt' ? l.v : l.t === 'num' ? isoFromSasDatetime(l.v) : null;
  };
  if (n.k === 'cmp') {
    const v = iso(n.val);
    if (v === null) return null;
    if (kind === 'date') {
      const map: Record<Cmp, [FilterOp, string]> = {
        eq: ['on', v], ne: ['noton', v], lt: ['before', v], gt: ['after', v], le: ['before', addDays(v, 1)], ge: ['after', addDays(v, -1)],
      };
      const [op, val] = map[n.op];
      return { column, op, values: [val] };
    }
    if (n.op === 'eq') return { column, op: 'on', values: [v] };
    if (n.op === 'ne') return { column, op: 'noton', values: [v] };
    if (n.op === 'lt') return { column, op: 'before', values: [timeOf(v) === '00:00:00' ? dayOf(v) : v] };
    if (n.op === 'gt') return { column, op: 'after', values: [timeOf(v) === '23:59:59' ? dayOf(v) : v] };
    return null;
  }
  if (n.k === 'between') {
    const a = iso(n.lo);
    const b = iso(n.hi);
    if (a === null || b === null) return null;
    if (kind === 'date') return { column, op: 'between', values: [a, b] };
    if (timeOf(a) === '00:00:00' && timeOf(b) === '23:59:59') {
      return dayOf(a) === dayOf(b) ? { column, op: 'on', values: [dayOf(a)] } : { column, op: 'between', values: [dayOf(a), dayOf(b)] };
    }
    return { column, op: 'between', values: [a, b] };
  }
  return null;
}

/**
 * A WHERE clause read back as filters: simple conditions joined by AND or
 * by OR at one level. Null when it is anything else (keep it as one Custom
 * WHERE filter); no filters for an empty clause.
 */
export function parseWhere(text: string, columns: readonly GridColumn[]): { mode: 'all' | 'any'; items: FilterDraft[] } | null {
  let ast: Node | null;
  try {
    ast = parse(text, columns);
  } catch {
    return null;
  }
  if (!ast) return { mode: 'all', items: [] };
  const mode = ast.k === 'or' ? 'any' : 'all';
  const parts = ast.k === 'and' || ast.k === 'or' ? ast.items : [ast];
  const items = parts.map((x) => nodeToItem(x, columns));
  return items.every((x): x is FilterDraft => x !== null) ? { mode, items } : null;
}

/** The filters a WHERE clause gives: its own filters, or one Custom WHERE filter. */
export function whereToState(text: string, columns: readonly GridColumn[], firstId: number): { state: FilterState; parsed: boolean } {
  const t = text.trim();
  const back = parseWhere(t, columns);
  const drafts = back ? back.items : [{ column: '', op: 'custom' as const, values: [], custom: t }];
  return { state: { mode: back?.mode ?? 'all', items: drafts.map((d, i) => ({ ...d, id: firstId + i })) }, parsed: !!back };
}
