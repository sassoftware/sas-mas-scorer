// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * SAS WHERE clauses for the Tables grid. One expression is the single source
 * of truth for a filter: quick filters and the row search write into it, and
 * the user can read and edit it. CAS and Compute share SAS WHERE syntax for
 * everything written here.
 */

export interface GridColumn {
  name: string;
  /** SAS type: numbers are `num`, everything else is text. */
  kind: 'num' | 'char';
  label?: string;
  format?: string;
  length?: number;
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

/** A column name usable in WHERE: plain names as they are, others as a name literal `'my col'n`. */
export function sasName(name: string): string {
  return PLAIN_NAME.test(name) ? name : `'${name.replace(/'/g, "''")}'n`;
}

/** A quoted SAS string literal. */
export function sasString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export type QuickFilter =
  | { kind: 'contains'; column: string; text: string }
  | { kind: 'equals'; column: string; value: string; numeric: boolean }
  | { kind: 'range'; column: string; min?: number; max?: number }
  | { kind: 'missing'; column: string; missing: boolean };

/** One quick filter as a WHERE term. */
export function quickFilterTerm(f: QuickFilter): string {
  const col = sasName(f.column);
  switch (f.kind) {
    case 'contains':
      return `index(upcase(${col}), ${sasString(f.text.toUpperCase())}) > 0`;
    case 'equals':
      return f.numeric && f.value.trim() !== '' && Number.isFinite(Number(f.value))
        ? `${col} = ${Number(f.value)}`
        : `${col} = ${sasString(f.value)}`;
    case 'range': {
      const parts: string[] = [];
      if (f.min !== undefined) parts.push(`${col} >= ${f.min}`);
      if (f.max !== undefined) parts.push(`${col} <= ${f.max}`);
      return parts.join(' and ') || '1 = 1';
    }
    case 'missing':
      return f.missing ? `missing(${col})` : `not missing(${col})`;
  }
}

/**
 * The row search: every text column that contains the text, case ignored.
 * Numbers are left out (their text form depends on the format). Null when
 * the table has no text column.
 */
export function searchTerm(text: string, columns: readonly GridColumn[]): string | null {
  const t = text.trim();
  if (!t) return null;
  const chars = columns.filter((c) => c.kind === 'char');
  if (chars.length === 0) return null;
  const lit = sasString(t.toUpperCase());
  return chars.map((c) => `index(upcase(${sasName(c.name)}), ${lit}) > 0`).join(' or ');
}

/** Joins WHERE parts with AND, each in brackets; empty parts are dropped. */
export function andWhere(...parts: Array<string | null | undefined>): string {
  const kept = parts.map((p) => (p ?? '').trim()).filter(Boolean);
  if (kept.length <= 1) return kept[0] ?? '';
  return kept.map((p) => `(${p})`).join(' and ');
}

export interface SortKey {
  column: string;
  descending: boolean;
}

/** The next sort after a click on a column header: ascending, descending, then off. Up to 3 keys with Shift. */
export function nextSort(sort: readonly SortKey[], column: string, add: boolean): SortKey[] {
  const at = sort.findIndex((s) => s.column === column);
  const current = at >= 0 ? sort[at] : null;
  const next: SortKey | null = !current ? { column, descending: false } : !current.descending ? { column, descending: true } : null;
  if (!add) return next ? [next] : [];
  const rest = sort.filter((s) => s.column !== column);
  if (!next) return rest;
  if (at >= 0) {
    const copy = [...sort];
    copy[at] = next;
    return copy;
  }
  return [...rest, next].slice(-3);
}

/** `order by` text for PROC SQL. */
export function orderByClause(sort: readonly SortKey[]): string {
  return sort.map((s) => `${sasName(s.column)}${s.descending ? ' desc' : ''}`).join(', ');
}
