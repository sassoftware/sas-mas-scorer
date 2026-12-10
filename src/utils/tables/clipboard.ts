// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Copying grid selections. One copy writes two flavours: tab-separated text,
 * which Excel splits into cells, and an HTML table, which Teams, Outlook,
 * Word and Excel paste as a real table. Values that Excel would change (codes
 * with leading zeros) are marked as text in the HTML.
 */

import { copyText } from '../apiErrors';

export type Cell = string | number | null | undefined;

const text = (v: Cell): string => (v === null || v === undefined ? '' : String(v));

/** Tab-separated, header row first; a cell with a tab, a line break or a quote is quoted. */
export function toTsv(header: readonly string[], rows: readonly Cell[][]): string {
  const cell = (v: Cell) => {
    const s = text(v);
    return /[\t\r\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join('\t')).join('\r\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** An HTML table with a styled header row. */
export function toHtmlTable(header: readonly string[], rows: readonly Cell[][]): string {
  const border = 'border:1px solid #999;padding:2px 6px';
  const th = header.map((h) => `<th style="${border};background:#eef2f7;font-weight:bold">${esc(h)}</th>`).join('');
  const body = rows
    .map((r) => {
      const tds = r
        .map((v) => {
          const s = text(v);
          const asText = typeof v === 'string' && /^0\d/.test(s.trim()) ? ";mso-number-format:'\\@'" : '';
          return `<td style="${border}${asText}">${esc(s)}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');
  return `<table style="border-collapse:collapse"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

/** A Markdown table (wikis, GitHub). */
export function toMarkdown(header: readonly string[], rows: readonly Cell[][]): string {
  const line = (r: readonly Cell[]) => `| ${r.map((v) => text(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`;
  return [line(header), `|${header.map(() => ' --- |').join('')}`, ...rows.map(line)].join('\n');
}

/** RFC 4180 CSV, header first. */
export function toCsv(header: readonly string[], rows: readonly Cell[][]): string {
  return csvLines([header, ...rows]);
}

/** Rows as RFC 4180 CSV lines, without a header or a final line break (for writing a file in blocks). */
export function csvLines(rows: readonly (readonly Cell[])[]): string {
  const cell = (v: Cell) => {
    const s = text(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/**
 * Copies a block of cells as TSV and an HTML table at once. Where the
 * clipboard refuses the two-flavour write, falls back to the TSV text alone.
 * Resolves to what was written.
 */
export async function copyCells(header: readonly string[], rows: readonly Cell[][]): Promise<'both' | 'text' | 'failed'> {
  const tsv = toTsv(header, rows);
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([tsv], { type: 'text/plain' }),
          'text/html': new Blob([toHtmlTable(header, rows)], { type: 'text/html' }),
        }),
      ]);
      return 'both';
    } catch {
      // fall through to plain text
    }
  }
  return (await copyText(tsv)) ? 'text' : 'failed';
}
