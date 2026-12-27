// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A minimal XLSX writer: one sheet, a bold frozen header row, text and
 * numbers. The workbook is a stored (uncompressed) zip built in chunks, so a
 * large sheet never has to be one string. Loaded only when an XLSX download
 * is asked for.
 *
 * Values are written as the grid shows them. In number columns a value that
 * is a plain number (optionally with comma thousands separators) becomes an
 * Excel number; anything else (dates, currency, formatted text) stays text,
 * so nothing is re-interpreted. A missing number (.) is an empty cell.
 */

import type { Cell } from './clipboard';

/** Excel's row limit, the header included. */
export const XLSX_MAX_ROWS = 1_048_576;

const enc = new TextEncoder();

// --- CRC-32 ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crcUpdate(crc: number, bytes: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** CRC-32 of bytes (exported for tests). */
export const crc32 = (bytes: Uint8Array): number => crcUpdate(0, bytes);

// --- XML ---
// Characters XML 1.0 does not allow are dropped.
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;

export function xmlText(s: string): string {
  return s.replace(INVALID_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const PLAIN_NUMBER = /^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?([eE][-+]?\d+)?$/;

/** The number a shown value stands for, when it is a plain number. */
export function plainNumber(v: string): number | null {
  const s = v.trim();
  if (!PLAIN_NUMBER.test(s)) return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function cellXml(v: Cell, numeric: boolean, style = 0): string {
  if (v === null || v === undefined || v === '') return '<c/>';
  const s = style ? ` s="${style}"` : '';
  if (typeof v === 'number') return Number.isFinite(v) ? `<c${s}><v>${v}</v></c>` : '<c/>';
  if (numeric) {
    // A SAS missing value is an empty cell in Excel.
    if (v.trim() === '.') return '<c/>';
    const n = plainNumber(v);
    if (n !== null) return `<c${s}><v>${n}</v></c>`;
  }
  // Excel's cell limit is 32,767 characters.
  const text = v.length > 32_767 ? v.slice(0, 32_767) : v;
  return `<c${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`;
}

/** Excel column letters of a 0-based index. */
export function colLetters(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// --- Zip (stored) ---
interface Entry {
  name: Uint8Array<ArrayBuffer>;
  chunks: Array<Uint8Array<ArrayBuffer>>;
  size: number;
  crc: number;
  offset: number;
}

const u16 = (v: number) => [v & 0xff, (v >>> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

/** A zip entry written a piece at a time: text is encoded (and its CRC taken) a megabyte at a time, so no large string is kept. */
class EntryWriter {
  private chunks: Array<Uint8Array<ArrayBuffer>> = [];
  private crc = 0;
  private size = 0;
  private buf = '';
  constructor(private readonly name: string) {}
  write(text: string): void {
    this.buf += text;
    if (this.buf.length > 1 << 20) this.flush();
  }
  private flush(): void {
    if (!this.buf) return;
    const b = enc.encode(this.buf);
    this.crc = crcUpdate(this.crc, b);
    this.size += b.length;
    this.chunks.push(b);
    this.buf = '';
  }
  done(): Entry {
    this.flush();
    if (this.size > 0xfffffffe) throw new Error('The sheet is too large for one file; choose fewer rows.');
    return { name: enc.encode(this.name), chunks: this.chunks, size: this.size, crc: this.crc, offset: 0 };
  }
}

function entry(name: string, parts: Iterable<string>): Entry {
  const w = new EntryWriter(name);
  for (const p of parts) w.write(p);
  return w.done();
}

function zip(entries: Entry[]): Blob {
  const out: BlobPart[] = [];
  let offset = 0;
  for (const e of entries) {
    e.offset = offset;
    const head = new Uint8Array([
      ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
      ...u32(e.crc), ...u32(e.size), ...u32(e.size), ...u16(e.name.length), ...u16(0),
    ]);
    out.push(head, e.name, ...e.chunks);
    offset += head.length + e.name.length + e.size;
  }
  const cdStart = offset;
  for (const e of entries) {
    const cd = new Uint8Array([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
      ...u32(e.crc), ...u32(e.size), ...u32(e.size), ...u16(e.name.length), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(0), ...u32(e.offset),
    ]);
    out.push(cd, e.name);
    offset += cd.length + e.name.length;
  }
  if (offset > 0xfffffffe) throw new Error('The workbook is too large for one file; choose fewer rows.');
  out.push(new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
    ...u32(offset - cdStart), ...u32(cdStart), ...u16(0),
  ]));
  return new Blob(out, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// --- Workbook ---

/**
 * A one-sheet workbook written as the rows arrive: each block is turned into
 * sheet XML and encoded at once, so a large download never holds every row
 * (or one huge string) in memory. Column widths come from the first rows.
 */
export class XlsxWriter {
  private sheet = new EntryWriter('xl/worksheets/sheet1.xml');
  private started = false;
  private count = 0;
  private readonly name: string;
  constructor(
    sheetName: string,
    private readonly header: readonly string[],
    private readonly numeric: readonly boolean[],
  ) {
    // Sheet names: 31 characters, none of []:*?/\
    this.name = sheetName.replace(/[[\]:*?/\\]/g, '_').slice(0, 31) || 'Sheet1';
  }

  private start(sample: readonly Cell[][]): void {
    this.started = true;
    const { header } = this;
    const widths = header.map((h, i) => Math.min(60, Math.max(8, h.length + 2, ...sample.slice(0, 200).map((r) => String(r[i] ?? '').length + 1))));
    // No <dimension>: it is optional, and the row count is known only at the end.
    this.sheet.write('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n');
    this.sheet.write('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
    this.sheet.write('<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>');
    this.sheet.write(`<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`);
    this.sheet.write('<sheetData>');
    this.sheet.write(`<row>${header.map((h) => cellXml(h, false, 1)).join('')}</row>`);
  }

  /** Adds rows below those added before. */
  add(rows: readonly Cell[][]): void {
    if (!this.started) this.start(rows);
    if (this.count + rows.length + 1 > XLSX_MAX_ROWS) throw new Error(`Excel holds at most ${(XLSX_MAX_ROWS - 1).toLocaleString()} rows below the header.`);
    this.count += rows.length;
    const { header, numeric } = this;
    for (const r of rows) {
      let x = '<row>';
      for (let i = 0; i < header.length; i++) x += cellXml(r[i], numeric[i]);
      this.sheet.write(`${x}</row>`);
    }
  }

  /** The workbook file. */
  finish(): Blob {
    if (!this.started) this.start([]);
    this.sheet.write('</sheetData></worksheet>');
    const name = this.name;
    const files: Entry[] = [
      entry('[Content_Types].xml', [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        '</Types>',
      ]),
      entry('_rels/.rels', [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
        '</Relationships>',
      ]),
      entry('xl/workbook.xml', [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
        `<sheets><sheet name="${xmlText(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ]),
      entry('xl/_rels/workbook.xml.rels', [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
        '</Relationships>',
      ]),
      entry('xl/styles.xml', [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>',
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>',
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
        '</styleSheet>',
      ]),
    ];
    files.push(this.sheet.done());
    return zip(files);
  }
}

/** A one-sheet workbook of the rows. `numeric[i]` marks number columns. */
export function buildXlsx(sheetName: string, header: readonly string[], rows: readonly Cell[][], numeric: readonly boolean[]): Blob {
  if (rows.length + 1 > XLSX_MAX_ROWS) throw new Error(`Excel holds at most ${(XLSX_MAX_ROWS - 1).toLocaleString()} rows below the header.`);
  const w = new XlsxWriter(sheetName, header, numeric);
  w.add(rows);
  return w.finish();
}
