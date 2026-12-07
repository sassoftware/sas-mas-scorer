// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Rows as a SAS DATA step with DATALINES, which recreates them as a table
 * (WORK.<table> unless another name is given) with the columns' types,
 * lengths, formats and labels. The values are written unformatted, as
 * stored, and read with list input (DSD), so the formats show them as the
 * source does.
 */

export interface DataStepColumn {
  name: string;
  kind: 'num' | 'char';
  length?: number;
  format?: string;
  label?: string;
}

export type RawValue = string | number | null | undefined;

const PLAIN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const LIBREF = /^[A-Za-z_][A-Za-z0-9_]{0,7}$/;

const varName = (n: string) => (PLAIN.test(n) ? n : `'${n.replace(/'/g, "''")}'n`);
const quoted = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** A member name usable without name literals: invalid characters become _, at most 32. */
export function memberName(table: string): string {
  let n = table.replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(n)) n = `_${n}`;
  return n.slice(0, 32) || '_TABLE';
}

/** The default output: WORK.<table>. */
export function defaultTarget(table: string): string {
  return `WORK.${memberName(table)}`;
}

/** Why a target name cannot be used, or null when it can (LIBREF.NAME or NAME). */
export function targetProblem(target: string): string | null {
  const t = target.trim();
  if (!t) return 'Give the table a name, for example WORK.MYTABLE.';
  const parts = t.split('.');
  if (parts.length > 2) return 'Use LIBREF.NAME or just NAME.';
  const [lib, mem] = parts.length === 2 ? parts : [null, parts[0]];
  if (lib !== null && !LIBREF.test(lib)) return 'A libref has 1 to 8 letters, digits or underscores and starts with a letter or underscore.';
  if (!PLAIN.test(mem)) return 'A table name has 1 to 32 letters, digits or underscores and starts with a letter or underscore.';
  return null;
}

const isMissingNum = (v: RawValue) =>
  v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) || (typeof v === 'string' && /^\s*(\.[A-Za-z_]?|NaN)?\s*$/.test(v));

/** A number as list input reads it back exactly. */
function numText(v: RawValue): string {
  if (isMissingNum(v)) return '';
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? String(n) : '';
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;

export interface DataStepResult {
  code: string;
  /** Values that held a line break, written with a space in its place. */
  lineBreaks: number;
}

/**
 * The DATA step. `rows` hold raw values in the order of `columns`; `source`
 * names where they came from (for the comment at the top).
 */
export function buildDataStep(target: string, columns: readonly DataStepColumn[], rows: readonly RawValue[][], source: string): DataStepResult {
  let lineBreaks = 0;
  // Character values: as stored, without trailing blanks, one line each.
  const charText = (v: RawValue): string => {
    if (v === null || v === undefined) return '';
    let s = String(v).replace(/\s+$/, '');
    if (/[\r\n]/.test(s)) {
      lineBreaks += 1;
      s = s.replace(/\r\n|\r|\n/g, ' ');
    }
    return s;
  };
  const lines: string[] = [];
  const longest = columns.map(() => 1);
  for (const row of rows) {
    const cells = columns.map((c, i) => {
      if (c.kind === 'num') return numText(row[i]);
      const s = charText(row[i]);
      longest[i] = Math.max(longest[i], byteLength(s));
      // Quoted when it holds the delimiter or a quote, or starts with a blank.
      return /[,"']|^\s/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    });
    lines.push(cells.join(','));
  }
  // DATALINES4 when a line holds a semicolon, which would end DATALINES.
  const four = lines.some((l) => l.includes(';'));
  const needsAny = columns.some((c) => !PLAIN.test(c.name));

  const lengths = columns.map(
    (c, i) => `${varName(c.name)} ${c.kind === 'num' ? Math.min(8, Math.max(3, c.length ?? 8)) : `$${Math.min(32767, Math.max(1, c.length ?? longest[i]))}`}`,
  );
  const formats = columns.filter((c) => c.format && !/^\$?\.?$/.test(c.format));
  const labels = columns.filter((c) => c.label);
  const wrap = (items: string[], head: string) => {
    const out: string[] = [];
    let line = `  ${head}`;
    for (const it of items) {
      if (line.length + it.length + 1 > 100 && line.trim() !== head) {
        out.push(line);
        line = `    ${it}`;
      } else line += ` ${it}`;
    }
    out.push(`${line};`);
    return out;
  };
  const fmt = (f: string) => (/\.\d*$/.test(f) ? f : `${f}.`);

  const code = [
    `/* ${rows.length.toLocaleString('en-US')} row${rows.length === 1 ? '' : 's'} of ${source}, ${columns.length} column${columns.length === 1 ? '' : 's'},`,
    '   copied from SAS MAS Scorer. The values are as stored; the FORMAT statement',
    '   shows them as the source does. A user-written format needs its catalog',
    '   in the FMTSEARCH path. */',
    ...(needsAny ? ['options validvarname=any;'] : []),
    `data ${target.trim()};`,
    '  infile datalines dsd truncover;',
    ...wrap(lengths, 'length'),
    ...wrap(columns.map((c) => varName(c.name)), 'input'),
    ...(formats.length ? wrap(formats.map((c) => `${varName(c.name)} ${fmt(c.format!)}`), 'format') : []),
    ...(labels.length ? wrap(labels.map((c) => `${varName(c.name)}=${quoted(c.label!.slice(0, 256))}`), 'label') : []),
    four ? 'datalines4;' : 'datalines;',
    ...lines,
    four ? ';;;;' : ';',
    'run;',
    '',
  ].join('\n');
  return { code, lineBreaks };
}
