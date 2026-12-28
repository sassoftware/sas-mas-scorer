// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The rows of a table, scrolled without end: no pages, no Next button. The
 * grid is virtual: it draws only the rows in view and fetches 200-row blocks
 * from the server just before the scroll reaches them, keeping a bounded set
 * of blocks in memory. The scrollbar and Ctrl+End jump straight to any row.
 *
 * Selection works like a spreadsheet: click and drag, Shift+click to extend,
 * Ctrl+click (Cmd+click) and Ctrl+drag to add more cells or ranges, Ctrl+click
 * a row number or column header to add the row or column, Shift+arrows,
 * Ctrl+A, Ctrl+Space for a column, Shift+Space for a row. Ctrl+C copies it as
 * tab-separated text plus an HTML table; ranges that do not line up are
 * copied as the rows and columns they cover, with the cells between them
 * left empty.
 *
 * Right-click a cell (or Shift+F10) for quick filters on its value; the
 * header menu has them too. Missing values show as "∅ missing" in italics,
 * and the row search's text is marked in the text columns it searches.
 * Under each header, an optional strip shows what the catalog's profile
 * says about the column.
 *
 * ARIA grid: the grid holds the focus and names the active cell with
 * aria-activedescendant; aria-rowcount gives the full row count.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MenuButton, type MenuItem } from '../common/MenuButton';
import { FIRST_BLOCK, type RawRow, type RowQuery, type TableReader } from '../../api/tables/tableReader';
import type { GridColumn, SortKey } from '../../utils/tables/where';
import { nextSort } from '../../utils/tables/where';
import { valueFilter, type FilterDraft } from '../../utils/tables/filterModel';
import { marked } from './FilterBuilder';
import { copyCells, toCsv, toMarkdown } from '../../utils/tables/clipboard';
import { copyText } from '../../utils/apiErrors';
import { buildDataStep } from '../../utils/tables/dataStep';
import { textWidth } from '../../utils/tables/textWidth';

export const BLOCK = FIRST_BLOCK;
const ROW_H = 28;
const HEADER_H = 34;
/** Extra header height for the column name under its label, and for the profile strip. */
const SUB_H = 14;
const STRIP_H = 38;
const NUM_W = 64;
/** Browsers cap element heights; beyond this the scroll is scaled. */
const MAX_PX = 8_000_000;
const MAX_BLOCKS = 40;
/** Block reads waiting at once: more would queue reads the scroll has already left behind. */
const MAX_INFLIGHT = 2;
/** Columns drawn either side of those in view. */
const COL_OVERSCAN = 3;
/** Rows are placed relative to a multiple of this, so a row keeps its position while the grid scrolls. */
const ROW_ANCHOR = 10_000;
/** Most rows one copy fetches. */
export const COPY_CAP = 50_000;
/** Rows per request when unformatted rows are read for a DATA step. */
const RAW_CHUNK = 2000;

export interface Selection {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

interface Props {
  gridId: string;
  reader: TableReader;
  columns: GridColumn[];
  query: RowQuery;
  /** Rows the filter leaves, null while counted. */
  total: number | null;
  showLabels: boolean;
  onSort: (sort: SortKey[]) => void;
  /** Adds a filter (the menus' quick filters). */
  onFilter: (d: FilterDraft) => void;
  /** Opens the filter editor on a column. */
  onAddFilter?: (column: string) => void;
  /** Opens the catalog's profile of a column. */
  onOpenProfile?: (column: string) => void;
  /** The profile strip under a header; the strip row shows when given. */
  strip?: (c: GridColumn, width: number) => React.ReactNode;
  /** Width the strip of a column needs (0 without a profile); the column is made that wide, within limits. */
  stripWidth?: (c: GridColumn) => number;
  /** The row search's text, marked in the text cells. */
  highlight?: string;
  onStatus: (text: string) => void;
  /** Rows and columns the selection covers (a single cell: 1 and 1). */
  onSelection?: (rows: number, cols: number) => void;
  /** Bumped by the toolbar's Copy button. */
  copyRequest?: number;
  /** How the next copy is written: cells for Excel and Teams (default), CSV or Markdown text, or a SAS DATA step. */
  copyAs?: CopyFormat;
  /** For a DATA step copy: the table it creates, where the rows come from, and whether to take every row and column. */
  dataStep?: { target: string; source: string; whole: boolean };
  /** Opens the statistics of a column. */
  onColumnStats?: (c: GridColumn) => void;
}

export type CopyFormat = 'cells' | 'csv' | 'markdown' | 'datastep';

/** A shown value that is missing: blank text, or a number shown as a dot. */
export const isMissingShown = (c: GridColumn, v: string): boolean => v === '' || (c.kind === 'num' && v === '.');

/**
 * A menu opened at the pointer (a cell's right-click menu): arrows, Home and
 * End move, Escape closes it and gives the focus back, Tab or a press outside
 * closes it.
 */
const ContextMenu: React.FC<{ x: number; y: number; label: string; title: React.ReactNode; items: MenuItem[]; onClose: (refocus: boolean) => void }> = ({
  x, y, label, title, items, onClose,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);
  const [focus, setFocus] = useState(enabled[0] ?? 0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, x))}px`;
    el.style.top = `${Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, y))}px`;
  }, [x, y]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(`[data-mi="${focus}"]`)?.focus();
  }, [focus]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose(false);
    };
    const away = () => onClose(false);
    document.addEventListener('mousedown', down);
    window.addEventListener('resize', away);
    return () => {
      document.removeEventListener('mousedown', down);
      window.removeEventListener('resize', away);
    };
  }, [onClose]);
  const move = (d: number) => {
    const at = enabled.indexOf(focus);
    setFocus(enabled[(at + d + enabled.length) % enabled.length] ?? focus);
  };
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className="sas-menu-button__menu tgrid__ctx"
      style={{ position: 'fixed', left: x, top: y }}
      onKeyDown={(e) => {
        switch (e.key) {
          case 'ArrowDown': move(1); break;
          case 'ArrowUp': move(-1); break;
          case 'Home': setFocus(enabled[0] ?? 0); break;
          case 'End': setFocus(enabled[enabled.length - 1] ?? 0); break;
          case 'Escape': e.stopPropagation(); onClose(true); break;
          case 'Tab': onClose(false); return;
          default: return;
        }
        e.preventDefault();
      }}
    >
      <p className="tgrid__ctx-title" aria-hidden="true">{title}</p>
      {items.map((it, i) => (
        <React.Fragment key={it.id}>
          {it.group && it.group !== items[i - 1]?.group && (
            <>
              <div role="separator" className="sas-menu-button__separator" />
              <div className="sas-menu-button__heading" aria-hidden="true">{it.group}</div>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            data-mi={i}
            tabIndex={i === focus ? 0 : -1}
            aria-disabled={it.disabled || undefined}
            className="sas-menu-button__item"
            onClick={() => {
              if (it.disabled) return;
              onClose(!/^(stats|add)/.test(it.id));
              it.onSelect();
            }}
          >
            <span className="sas-menu-button__item-label">{it.label}</span>
            {it.description && <span className="sas-menu-button__item-desc">{it.description}</span>}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};

/** Sorted, merged row intervals of the ranges. */
function rowIntervals(ranges: readonly Selection[]): Array<[number, number]> {
  const sorted = ranges.map((s) => [s.r0, s.r1] as [number, number]).sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Rows and columns the ranges cover. */
export function coverage(ranges: readonly Selection[]): { rows: number; cols: number[] } {
  const rows = rowIntervals(ranges).reduce((n, [a, b]) => n + b - a + 1, 0);
  const cols = new Set<number>();
  for (const s of ranges) for (let c = s.c0; c <= s.c1; c += 1) cols.add(c);
  return { rows, cols: [...cols].sort((a, b) => a - b) };
}

interface RowProps {
  r: number;
  top: number;
  width: number;
  /** The row's shown values; undefined while its block is read. */
  cells: string[] | undefined;
  columns: GridColumn[];
  lefts: number[];
  widths: number[];
  /** The columns drawn: those in view and a few either side. */
  from: number;
  to: number;
  /** Selected column spans on this row, as "c0-c1,c0-c1" (a string, so an unchanged row skips its render). */
  sel: string;
  /** The active cell's column when it is on this row, else -1. */
  activeC: number;
  highlight?: string;
  gridId: string;
}

/** One row of the grid. Memoized: scrolling draws only the rows that come into view. */
const GridRow = React.memo(function GridRow({ r, top, width, cells, columns, lefts, widths, from, to, sel, activeC, highlight, gridId }: RowProps) {
  const spans = sel ? sel.split(',').map((s) => s.split('-').map(Number)) : [];
  const out: React.ReactNode[] = [];
  for (let ci = from; ci <= to; ci += 1) {
    const c = columns[ci];
    const v = cells?.[ci];
    const selected = spans.some(([a, b]) => ci >= a && ci <= b);
    const miss = v !== undefined && isMissingShown(c, v);
    out.push(
      <div
        key={c.name}
        id={`${gridId}-r${r}-c${ci}`}
        role="gridcell"
        aria-colindex={ci + 2}
        aria-selected={selected || undefined}
        data-r={r}
        data-c={ci}
        className={`tgrid__cell${c.kind === 'num' ? ' tgrid__cell--num' : ''}${selected ? ' tgrid__cell--sel' : ''}${activeC === ci ? ' tgrid__cell--active' : ''}${v === undefined ? ' tgrid__cell--pending' : ''}`}
        style={{ left: lefts[ci], width: widths[ci] }}
        title={v && v.length > 30 ? v : undefined}
      >
        {v === undefined ? '' : miss ? (
          <span className="tgrid__miss"><span aria-hidden="true">∅ </span>missing</span>
        ) : highlight && c.kind === 'char' ? marked(v, highlight) : v}
      </div>,
    );
  }
  return (
    <div role="row" aria-rowindex={r + 2} className={`tgrid__row${r % 2 ? ' tgrid__row--odd' : ''}`} style={{ top, width }}>
      <div role="rowheader" className="tgrid__num" data-r={r} data-c={-1} style={{ width: NUM_W }}>
        {(r + 1).toLocaleString()}
      </div>
      {out}
    </div>
  );
});

/** The first column whose right edge passes x (lefts ascending). */
function columnAt(lefts: readonly number[], widths: readonly number[], x: number): number {
  let lo = 0;
  let hi = lefts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lefts[mid] + widths[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Header space besides the name: padding, the sort mark, the ⋮ menu and the border. */
const HEAD_EXTRA = 16 + 14 + 24 + 4;
const MIN_W = 70;
const MAX_W = 320;
/** The narrowest a column can be made by hand. */
const MIN_SET_W = 48;

/** A column wide enough for its header (as drawn), its values (estimated from the length) and its profile strip. */
const colWidth = (c: GridColumn, showLabel: boolean, stripW = 0) => {
  const head = textWidth(showLabel && c.label ? c.label : c.name, 'sm', 600) + HEAD_EXTRA;
  const sub = showLabel && c.label && c.label !== c.name ? textWidth(c.name, 'xs') + HEAD_EXTRA : 0;
  const body = (c.kind === 'num' ? 10 : Math.min(c.length ?? 12, 40)) * 8 + 16;
  return Math.max(MIN_W, Math.min(MAX_W, Math.max(head, sub, body, stripW)));
};

const TableGridView: React.FC<Props> = ({
  gridId, reader, columns, query, total, showLabels, onSort, onFilter, onAddFilter, onOpenProfile, strip, stripWidth, highlight, onStatus, onSelection, copyRequest,
  copyAs = 'cells', dataStep, onColumnStats,
}) => {
  const headH = HEADER_H + (showLabels && columns.some((c) => c.label && c.label !== c.name) ? SUB_H : 0) + (strip ? STRIP_H : 0);
  const [ctx, setCtx] = useState<{ x: number; y: number; r: number; c: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewH, setViewH] = useState(400);
  const [viewW, setViewW] = useState(1200);
  const [blocks, setBlocks] = useState<Map<number, string[][]>>(new Map());
  const [failed, setFailed] = useState<string | null>(null);
  const inflight = useRef(new Set<number>());
  const generation = useRef(0);
  /** Widths set by dragging or from the column menu, by column name; kept when the others are worked out again. */
  const dragged = useRef(new Map<string, number>());
  const fit = useCallback(
    () => columns.map((c) => dragged.current.get(c.name) ?? colWidth(c, showLabels, stripWidth?.(c) ?? 0)),
    [columns, showLabels, stripWidth],
  );
  const [widths, setWidths] = useState<number[]>(fit);
  const [active, setActive] = useState({ r: 0, c: 0 });
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  /** Ranges added before the current one with Ctrl+click. */
  const [ranges, setRanges] = useState<Selection[]>([]);
  const dragging = useRef(false);

  // Again when the columns, labels or strip change (the catalog profile arrives after the rows).
  useEffect(() => setWidths(fit()), [fit]);

  // A new query starts over.
  const queryKey = `${query.where}\u0000${JSON.stringify(query.sort)}\u0000${columns.map((c) => c.name).join(',')}`;
  useEffect(() => {
    generation.current += 1;
    inflight.current.clear();
    setBlocks(new Map());
    setFailed(null);
    setActive({ r: 0, c: 0 });
    setAnchor(null);
    setRanges([]);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [queryKey, reader]);

  // One render per frame while scrolling, however many scroll events come.
  const scrollFrame = useRef(0);
  const onScroll = useCallback(() => {
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      if (scrollRef.current) {
        setScrollTop(scrollRef.current.scrollTop);
        setScrollLeft(scrollRef.current.scrollLeft);
      }
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);

  // Rows known so far: the count, or what the blocks show until it comes.
  const lastBlock = blocks.size ? Math.max(...blocks.keys()) : -1;
  const lastRows = lastBlock >= 0 ? blocks.get(lastBlock)!.length : 0;
  const exactFromBlocks = lastBlock >= 0 && lastRows < BLOCK ? lastBlock * BLOCK + lastRows : null;
  const rowCount = total ?? exactFromBlocks ?? (lastBlock >= 0 ? (lastBlock + 2) * BLOCK : 0);
  const atLeast = total === null && exactFromBlocks === null;

  const bodyH = Math.max(ROW_H, viewH - headH);
  const fullPx = rowCount * ROW_H;
  const virtPx = Math.min(fullPx, MAX_PX);
  const scale = fullPx > virtPx ? (fullPx - bodyH) / Math.max(1, virtPx - bodyH) : 1;
  const offset = scrollTop * scale;
  const first = Math.max(0, Math.floor(offset / ROW_H));
  const visibleCount = Math.ceil(bodyH / ROW_H) + 1;
  const last = Math.min(rowCount - 1, first + visibleCount);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      setViewH(el.clientHeight);
      setViewW(el.clientWidth);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  // The block reads go through one server session, one at a time. Only a few
  // wait at once, and each free slot goes to a block in view now: a fast drag
  // of the scrollbar does not leave a queue of blocks it has already passed.
  const firstRef = useRef(first);
  firstRef.current = first;
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const wanted = useRef({ from: 0, to: -1 });

  const fetchBlock = useCallback(async (b: number) => {
    if (inflight.current.has(b)) return;
    inflight.current.add(b);
    const gen = generation.current;
    try {
      const rows = await reader.rows(query, b * BLOCK, BLOCK, columns);
      if (gen !== generation.current) return;
      setBlocks((prev) => {
        const next = new Map(prev);
        next.set(b, rows);
        if (next.size > MAX_BLOCKS) {
          // Keep the blocks nearest the rows in view.
          const centre = Math.floor(firstRef.current / BLOCK);
          const far = [...next.keys()].sort((x, y) => Math.abs(y - centre) - Math.abs(x - centre));
          for (const k of far.slice(0, next.size - MAX_BLOCKS)) next.delete(k);
        }
        return next;
      });
    } catch (e) {
      if (gen === generation.current) setFailed((e as Error).message);
    } finally {
      if (gen === generation.current) inflight.current.delete(b);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reader, queryKey]);

  // Fetch the blocks in view, and the next one ahead of the scroll. A block
  // that arrives changes `blocks`, which runs this again for the next one.
  useEffect(() => {
    if (failed) return;
    const fromB = Math.floor(first / BLOCK);
    let toB = Math.floor((last + BLOCK / 2) / BLOCK);
    if (rowCount > 0 && !atLeast) toB = Math.min(toB, Math.floor((rowCount - 1) / BLOCK));
    wanted.current = blocks.size === 0 && rowCount === 0 && total === null ? { from: 0, to: 0 } : { from: fromB, to: toB };
    for (let b = wanted.current.from; b <= wanted.current.to && inflight.current.size < MAX_INFLIGHT; b += 1) {
      if (!blocksRef.current.has(b)) void fetchBlock(b);
    }
  }, [first, last, blocks, fetchBlock, failed, rowCount, atLeast, total]);

  const cell = (r: number, c: number): string | undefined => blocks.get(Math.floor(r / BLOCK))?.[r % BLOCK]?.[c];

  const sel = useMemo<Selection | null>(
    () =>
      anchor
        ? { r0: Math.min(anchor.r, active.r), r1: Math.max(anchor.r, active.r), c0: Math.min(anchor.c, active.c), c1: Math.max(anchor.c, active.c) }
        : null,
    [anchor, active],
  );
  // Every selected range: those added with Ctrl+click and the current one
  // (the active cell counts once other ranges are added).
  const allSel = useMemo<Selection[]>(() => {
    const current = sel ?? (ranges.length ? { r0: active.r, r1: active.r, c0: active.c, c1: active.c } : null);
    return current ? [...ranges, current] : ranges;
  }, [ranges, sel, active]);
  const cover = useMemo(() => coverage(allSel.length ? allSel : [{ r0: active.r, r1: active.r, c0: active.c, c1: active.c }]), [allSel, active]);
  useEffect(() => onSelection?.(cover.rows, cover.cols.length), [cover]); // eslint-disable-line react-hooks/exhaustive-deps

  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = NUM_W;
    for (const w of widths) {
      out.push(x);
      x += w;
    }
    return { out, width: x };
  }, [widths]);

  // Keep the active cell in view.
  const reveal = useCallback((r: number, c: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const rowTop = r * ROW_H;
    if (rowTop < offset) el.scrollTop = rowTop / scale;
    else if (rowTop + ROW_H > offset + bodyH) el.scrollTop = (rowTop + ROW_H - bodyH) / scale;
    const x = lefts.out[c] ?? 0;
    const w = widths[c] ?? 0;
    if (x - NUM_W < el.scrollLeft) el.scrollLeft = x - NUM_W;
    else if (x + w > el.scrollLeft + el.clientWidth) el.scrollLeft = x + w - el.clientWidth;
  }, [offset, scale, bodyH, lefts, widths]);

  const moveTo = (r: number, c: number, extend: boolean) => {
    const rr = Math.max(0, Math.min(Math.max(0, rowCount - 1), r));
    const cc = Math.max(0, Math.min(columns.length - 1, c));
    if (extend) setAnchor((a) => a ?? active);
    else {
      setAnchor(null);
      setRanges([]);
    }
    setActive({ r: rr, c: cc });
    reveal(rr, cc);
  };

  /**
   * The cells of the ranges: the rows and columns they cover, in grid order,
   * with cells outside every range left empty. Formatted rows come from the
   * blocks in memory (others are fetched); unformatted ones are read anew.
   * At most COPY_CAP rows.
   */
  const gatherCells = useCallback(async (sels: readonly Selection[], raw: boolean): Promise<{ rows: RawRow[]; cols: number[]; capped: boolean }> => {
    const { cols } = coverage(sels);
    const covered = (r: number, c: number) => sels.length === 1 || sels.some((s) => r >= s.r0 && r <= s.r1 && c >= s.c0 && c <= s.c1);
    const out: RawRow[] = [];
    let capped = false;
    const extra = new Map<number, string[][]>();
    for (const [a, b0] of rowIntervals(sels)) {
      if (out.length >= COPY_CAP) {
        capped = true;
        break;
      }
      const b = Math.min(b0, a + (COPY_CAP - out.length) - 1);
      if (b < b0) capped = true;
      if (raw) {
        for (let start = a; start <= b; start += RAW_CHUNK) {
          const n = Math.min(RAW_CHUNK, b - start + 1);
          const chunk = await reader.rawRows(query, start, n, columns);
          chunk.forEach((row, k) => out.push(cols.map((c) => (covered(start + k, c) ? row[c] ?? null : null))));
          if (chunk.length < n) return { rows: out, cols, capped: false };
        }
      } else {
        // Blocks not in memory are read RAW_CHUNK rows at a time (a run of
        // blocks per request), not one 200-row block per request.
        const lastB = Math.floor(b / BLOCK);
        const missing = (k: number) => !blocks.has(k) && !extra.has(k);
        for (let blk = Math.floor(a / BLOCK); blk <= lastB; ) {
          if (!missing(blk)) {
            blk += 1;
            continue;
          }
          let end = blk;
          while (end < lastB && missing(end + 1) && (end + 2 - blk) * BLOCK <= RAW_CHUNK) end += 1;
          const got = await reader.rows(query, blk * BLOCK, (end - blk + 1) * BLOCK, columns);
          for (let k = blk; k <= end; k += 1) extra.set(k, got.slice((k - blk) * BLOCK, (k - blk + 1) * BLOCK));
          blk = end + 1;
        }
        for (let r = a; r <= b; r += 1) {
          const row = (blocks.get(Math.floor(r / BLOCK)) ?? extra.get(Math.floor(r / BLOCK)))?.[r % BLOCK];
          if (!row) break;
          out.push(cols.map((c) => (covered(r, c) ? row[c] : '')));
        }
      }
    }
    return { rows: out, cols, capped };
  }, [blocks, reader, query, columns]);

  /** Copies the selection; Ctrl+C and the menus copy cells, the toolbar asks for its format. */
  const copySelection = useCallback(async (as: CopyFormat = 'cells') => {
    const copyAs = as;
    const whole = copyAs === 'datastep' && dataStep?.whole;
    const sels: Selection[] = whole
      ? [{ r0: 0, r1: Math.max(0, (total ?? COPY_CAP) - 1), c0: 0, c1: columns.length - 1 }]
      : allSel.length ? allSel : [{ r0: active.r, r1: active.r, c0: active.c, c1: active.c }];
    const n = coverage(sels).rows;
    if (n > BLOCK || copyAs === 'datastep') onStatus(`Reading ${Math.min(n, COPY_CAP).toLocaleString()} row${n === 1 ? '' : 's'} to copy…`);
    try {
      const { rows, cols, capped } = await gatherCells(sels, copyAs === 'datastep');
      const header = cols.map((c) => columns[c].name);
      const what = `${rows.length.toLocaleString()} row${rows.length === 1 ? '' : 's'} × ${header.length} column${header.length === 1 ? '' : 's'}`;
      const cap = capped ? ` Copies stop at ${COPY_CAP.toLocaleString()} rows; use Download for more.` : '';
      if (copyAs === 'datastep') {
        const target = dataStep?.target ?? 'WORK.COPY';
        const { code, lineBreaks } = buildDataStep(target, cols.map((c) => columns[c]), rows, dataStep?.source ?? 'the table');
        const ok = await copyText(code);
        onStatus(
          ok
            ? `Copied a DATA step that creates ${target} with ${what}.${lineBreaks ? ` ${lineBreaks} value${lineBreaks === 1 ? '' : 's'} with line breaks got spaces instead.` : ''}${cap}`
            : 'The clipboard refused the copy.',
        );
        return;
      }
      const text = rows as string[][];
      const how =
        copyAs === 'cells'
          ? await copyCells(header, text)
          : (await copyText(copyAs === 'csv' ? toCsv(header, text) : toMarkdown(header, text))) ? copyAs : 'failed';
      const as =
        how === 'both' ? ' (paste into Excel, Teams, Outlook or Word as a table)' : how === 'csv' ? ' as CSV' : how === 'markdown' ? ' as a Markdown table' : ' as text';
      onStatus(how === 'failed' ? 'The clipboard refused the copy.' : `Copied ${what}${as}.${cap}`);
    } catch (e) {
      onStatus(`The rows could not be fetched: ${(e as Error).message}`);
    }
  }, [allSel, active, columns, gatherCells, onStatus, dataStep, total]);

  useEffect(() => {
    if (copyRequest) void copySelection(copyAs);
  }, [copyRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  /** "Only this value" / "Exclude this value" for a cell: compared as stored, not as formatted. */
  const filterOnValue = async (r: number, ci: number, exclude: boolean) => {
    const c = columns[ci];
    const shown = cell(r, ci);
    if (!c || shown === undefined) return;
    let raw: string | number | null | undefined;
    try {
      raw = (await reader.rawRows(query, r, 1, columns))[0]?.[ci];
    } catch {
      raw = undefined;
    }
    const missing = raw === null || (typeof raw === 'string' && raw.trim() === '') || (raw === undefined && isMissingShown(c, shown));
    if (missing) {
      onFilter({ column: c.name, op: exclude ? 'notmissing' : 'missing', values: [] });
      return;
    }
    const d = valueFilter(c, shown, raw, exclude);
    if (d) onFilter(d);
    else onStatus(`The shown value ${shown} of ${c.name} cannot be filtered on exactly. Use Add filter and enter the value.`);
  };

  const shownAt = (r: number, ci: number): string | undefined => {
    const v = cell(r, ci);
    return v === undefined || !columns[ci] ? undefined : isMissingShown(columns[ci], v) ? '∅ missing' : v;
  };

  /** The filter part of the header and cell menus. `r` is the row whose value is used. */
  const filterItems = (ci: number, r: number): MenuItem[] => {
    const c = columns[ci];
    const shown = shownAt(r, ci);
    const has = shown !== undefined;
    const what = has ? `Row ${(r + 1).toLocaleString()}: ${shown.length > 40 ? `${shown.slice(0, 39)}…` : shown}` : 'Select a cell in this column first';
    return [
      { id: 'only', label: 'Only this value', description: what, group: 'Filter', disabled: !has, onSelect: () => void filterOnValue(r, ci, false) },
      { id: 'exclude', label: 'Exclude this value', description: what, group: 'Filter', disabled: !has, onSelect: () => void filterOnValue(r, ci, true) },
      { id: 'missing', label: 'Only missing', group: 'Filter', onSelect: () => onFilter({ column: c.name, op: 'missing', values: [] }) },
      { id: 'notmissing', label: 'Hide missing', group: 'Filter', onSelect: () => onFilter({ column: c.name, op: 'notmissing', values: [] }) },
      ...(onAddFilter ? [{ id: 'addfilter', label: `Add a filter on ${c.name}…`, group: 'Filter', onSelect: () => onAddFilter(c.name) }] : []),
    ];
  };

  const cellMenu = (ci: number, r: number): MenuItem[] => [
    { id: 'copy', label: 'Copy', description: 'Ctrl+C, for Excel and Teams', onSelect: () => void copySelection('cells') },
    ...(onColumnStats ? [{ id: 'stats', label: 'Column statistics', description: columns[ci].name, onSelect: () => onColumnStats(columns[ci]) }] : []),
    ...filterItems(ci, r),
  ];

  const openCellMenu = (r: number, c: number, x: number, y: number) => {
    if (c < 0 || r < 0 || r >= rowCount) return;
    setCtx({ r, c, x, y });
  };

  const closeCellMenu = useCallback((refocus: boolean) => {
    setCtx(null);
    if (refocus) scrollRef.current?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Keys in a column's menu are the menu's, not the grid's.
    if ((e.target as HTMLElement).closest('.tgrid__menu')) return;
    const page = Math.max(1, Math.floor(bodyH / ROW_H) - 1);
    const ext = e.shiftKey;
    const ctrl = e.ctrlKey || e.metaKey;
    switch (e.key) {
      case 'ArrowDown': moveTo(ctrl ? rowCount - 1 : active.r + 1, active.c, ext); break;
      case 'ArrowUp': moveTo(ctrl ? 0 : active.r - 1, active.c, ext); break;
      case 'ArrowRight': moveTo(active.r, ctrl ? columns.length - 1 : active.c + 1, ext); break;
      case 'ArrowLeft': moveTo(active.r, ctrl ? 0 : active.c - 1, ext); break;
      case 'PageDown': moveTo(active.r + page, active.c, ext); break;
      case 'PageUp': moveTo(active.r - page, active.c, ext); break;
      case 'Home': moveTo(ctrl ? 0 : active.r, 0, ext); break;
      case 'End': moveTo(ctrl ? rowCount - 1 : active.r, columns.length - 1, ext); break;
      case 'a':
      case 'A':
        if (!ctrl) return;
        setRanges([]);
        setAnchor({ r: 0, c: 0 });
        setActive({ r: Math.max(0, rowCount - 1), c: columns.length - 1 });
        onStatus(`Selected all ${rowCount.toLocaleString()}${atLeast ? '+' : ''} rows.`);
        break;
      case ' ':
        if (ctrl || ext) setRanges([]);
        if (ctrl) {
          setAnchor({ r: 0, c: active.c });
          setActive({ r: Math.max(0, rowCount - 1), c: active.c });
        } else if (ext) {
          setAnchor({ r: active.r, c: 0 });
          setActive({ r: active.r, c: columns.length - 1 });
        } else return;
        break;
      case 'c':
      case 'C':
        if (!ctrl) return;
        void copySelection('cells');
        break;
      case 'ContextMenu':
      case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        const el = document.getElementById(cellId(active.r, active.c));
        const box = (el ?? scrollRef.current)?.getBoundingClientRect();
        if (box) openCellMenu(active.r, active.c, box.left + 8, box.bottom + 2);
        break;
      }
      case 'Escape':
        if (!anchor && ranges.length === 0) return;
        setAnchor(null);
        setRanges([]);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const cellAt = (e: React.MouseEvent): { r: number; c: number } | null => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-r]');
    if (!t) return null;
    return { r: Number(t.dataset.r), c: Number(t.dataset.c ?? -1) };
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const at = cellAt(e);
    if (!at) return;
    scrollRef.current?.focus({ preventScroll: true });
    const add = e.ctrlKey || e.metaKey;
    // Ctrl+click keeps what is selected and starts another range.
    if (add && !e.shiftKey) setRanges(allSel.length ? allSel : [{ r0: active.r, r1: active.r, c0: active.c, c1: active.c }]);
    else if (!e.shiftKey) setRanges([]);
    if (at.c < 0) {
      // Row number: the whole row(s).
      setAnchor(e.shiftKey && anchor ? { r: anchor.r, c: 0 } : { r: at.r, c: 0 });
      setActive({ r: at.r, c: columns.length - 1 });
    } else if (e.shiftKey) {
      setAnchor((a) => a ?? active);
      setActive(at);
    } else {
      setAnchor(at);
      setActive(at);
    }
    dragging.current = true;
    e.preventDefault();
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!dragging.current) return;
    const at = cellAt(e);
    // Moves within one cell change nothing: no render.
    if (at && at.c >= 0) setActive((p) => (p.r === at.r && p.c === at.c ? p : at));
  };

  useEffect(() => {
    const up = () => {
      dragging.current = false;
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  const startResize = (i: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = widths[i];
    const name = columns[i]?.name;
    const move = (ev: MouseEvent) => {
      const w = Math.max(MIN_SET_W, w0 + ev.clientX - x0);
      if (name) dragged.current.set(name, w);
      setWidths((ws) => ws.map((x, k) => (k === i ? w : x)));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /** Sets a column's width from its menu; null goes back to the automatic width. */
  const setColumnWidth = (name: string, w: number | null) => {
    if (w === null) dragged.current.delete(name);
    else dragged.current.set(name, Math.max(MIN_SET_W, Math.round(w)));
    setWidths(fit());
  };

  const sortOf = (name: string) => {
    const i = query.sort.findIndex((s) => s.column === name);
    return i < 0 ? null : { ...query.sort[i], n: i + 1 };
  };

  /** Selects a whole column; `add` keeps what is selected. */
  const selectColumn = (i: number, add: boolean) => {
    setRanges(add ? (allSel.length ? allSel : [{ r0: active.r, r1: active.r, c0: active.c, c1: active.c }]) : []);
    setAnchor({ r: 0, c: i });
    setActive({ r: Math.max(0, rowCount - 1), c: i });
    scrollRef.current?.focus({ preventScroll: true });
  };

  const headerMenu = (c: GridColumn): MenuItem[] => {
    const i = columns.indexOf(c);
    const w = widths[i];
    return [
      ...(onColumnStats ? [{ id: 'stats', label: 'Column statistics', description: 'On the rows the filter keeps', onSelect: () => onColumnStats(c) }] : []),
      ...(onOpenProfile ? [{ id: 'profile', label: 'Open the full profile', description: 'The catalog\u2019s profile of the column', onSelect: () => onOpenProfile(c.name) }] : []),
      { id: 'asc', label: 'Sort ascending', onSelect: () => onSort([{ column: c.name, descending: false }]) },
      { id: 'desc', label: 'Sort descending', onSelect: () => onSort([{ column: c.name, descending: true }]) },
      { id: 'add', label: 'Add as next sort key', description: 'Up to 3 keys', onSelect: () => onSort(nextSort(query.sort, c.name, true)), disabled: query.sort.length >= 3 && !sortOf(c.name) },
      { id: 'clear', label: 'Clear the sort', onSelect: () => onSort([]), disabled: query.sort.length === 0 },
      // The menu closes after each choice, so a step is large.
      { id: 'wider', label: 'Make wider', onSelect: () => setColumnWidth(c.name, Math.max(w + 80, w * 1.5)) },
      { id: 'narrower', label: 'Make narrower', onSelect: () => setColumnWidth(c.name, Math.min(w - 80, w / 1.5)), disabled: w <= MIN_SET_W },
      { id: 'resetwidth', label: 'Reset the width', onSelect: () => setColumnWidth(c.name, null), disabled: !dragged.current.has(c.name) },
      ...filterItems(i, active.r),
      {
        id: 'select', label: 'Select the column', group: 'Select', onSelect: () => selectColumn(i, false),
      },
      {
        id: 'addcol', label: 'Add the column to the selection', description: 'Ctrl+click the header', group: 'Select',
        onSelect: () => selectColumn(i, true),
      },
    ];
  };

  const inSel = (r: number, c: number) => allSel.some((s) => r >= s.r0 && r <= s.r1 && c >= s.c0 && c <= s.c1);
  const cellId = (r: number, c: number) => `${gridId}-r${r}-c${c}`;

  // The columns drawn: those in view and a few either side.
  const colFrom = columns.length ? Math.max(0, columnAt(lefts.out, widths, scrollLeft + NUM_W) - COL_OVERSCAN) : 0;
  const colTo = columns.length ? Math.min(columns.length - 1, columnAt(lefts.out, widths, scrollLeft + viewW) + COL_OVERSCAN) : -1;

  // Rows sit in a layer placed at a multiple of ROW_ANCHOR rows, so a row's own
  // position stays the same while the grid scrolls and it is not drawn again.
  const anchor0 = Math.floor(first / ROW_ANCHOR) * ROW_ANCHOR;
  const layerTop = scrollTop + (anchor0 * ROW_H - offset);
  const rowsOut: React.ReactNode[] = [];
  for (let r = first; r <= last && r < rowCount; r += 1) {
    const loaded = blocks.get(Math.floor(r / BLOCK))?.[r % BLOCK];
    if (!loaded && !atLeast && exactFromBlocks !== null && r >= exactFromBlocks) break;
    let rowSel = '';
    for (const s of allSel) if (r >= s.r0 && r <= s.r1) rowSel += `${rowSel ? ',' : ''}${s.c0}-${s.c1}`;
    rowsOut.push(
      <GridRow
        key={r}
        r={r}
        top={(r - anchor0) * ROW_H}
        width={lefts.width}
        cells={loaded}
        columns={columns}
        lefts={lefts.out}
        widths={widths}
        from={colFrom}
        to={colTo}
        sel={rowSel}
        activeC={active.r === r ? active.c : -1}
        highlight={highlight}
        gridId={gridId}
      />,
    );
  }

  return (
    <div className="tgrid-wrap">
      {failed && (
        <div className="tgrid__failed" role="alert">
          The rows could not be read: {failed}{' '}
          <button type="button" className="tables-link" onClick={() => { generation.current += 1; inflight.current.clear(); setFailed(null); setBlocks(new Map()); }}>
            Try again
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        className="tgrid"
        role="grid"
        tabIndex={0}
        aria-label="Table rows"
        aria-rowcount={atLeast ? -1 : rowCount + 1}
        aria-colcount={columns.length + 1}
        aria-multiselectable="true"
        aria-activedescendant={rowCount > 0 && active.r >= first && active.r <= last && active.c >= colFrom && active.c <= colTo ? cellId(active.r, active.c) : undefined}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onContextMenu={(e) => {
          const at = cellAt(e);
          if (!at || at.c < 0) return;
          e.preventDefault();
          scrollRef.current?.focus({ preventScroll: true });
          if (!inSel(at.r, at.c)) {
            setRanges([]);
            setAnchor(null);
            setActive(at);
          }
          openCellMenu(at.r, at.c, e.clientX, e.clientY);
        }}
      >
        <div role="row" aria-rowindex={1} className="tgrid__head" style={{ width: lefts.width, height: headH }}>
          <div role="columnheader" className="tgrid__num tgrid__num--head" style={{ width: NUM_W }}>
            <span className="sr-only">Row</span>#
          </div>
          {columns.slice(colFrom, colTo + 1).map((c, k) => {
            const ci = colFrom + k;
            const s = sortOf(c.name);
            return (
              <div
                key={c.name}
                role="columnheader"
                aria-colindex={ci + 2}
                aria-sort={s ? (s.descending ? 'descending' : 'ascending') : undefined}
                className={`tgrid__hcell${c.kind === 'num' ? ' tgrid__hcell--num' : ''}${strip ? ' tgrid__hcell--strip' : ''}`}
                style={{ left: lefts.out[ci], width: widths[ci] }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  (e.currentTarget.querySelector('.tgrid__menu button') as HTMLButtonElement | null)?.click();
                }}
              >
                <button
                  type="button"
                  className="tgrid__sort"
                  onClick={(e) => {
                    if (e.ctrlKey || e.metaKey) {
                      selectColumn(ci, true);
                      return;
                    }
                    onSort(nextSort(query.sort, c.name, e.shiftKey));
                  }}
                  title={`${c.name}${c.label ? ` — ${c.label}` : ''}${c.format ? ` (format ${c.format})` : ''}\nClick to sort, Shift+click to add a sort key, Ctrl+click to select the column. Right-click for more.`}
                >
                  <span className="tgrid__hnames">
                    <span className="tgrid__hname">{showLabels && c.label ? c.label : c.name}</span>
                    {headH - (strip ? STRIP_H : 0) > HEADER_H && (
                      <span className="tgrid__hsub">{showLabels && c.label && c.label !== c.name ? c.name : ' '}</span>
                    )}
                  </span>
                  {s && (
                    <span className="tgrid__sortmark" aria-hidden="true">
                      {s.descending ? '▼' : '▲'}
                      {query.sort.length > 1 ? s.n : ''}
                    </span>
                  )}
                </button>
                <span className="tgrid__menu">
                  <MenuButton
                    label="⋮"
                    ariaLabel={`Column ${c.name} actions`}
                    items={headerMenu(c)}
                    hideChevron
                    floating
                    alignEnd={lefts.out[ci] + widths[ci] - scrollLeft > 320}
                    triggerClassName="tgrid__menu-trigger"
                  />
                </span>
                {strip && <span className="tgrid__strip">{strip(c, widths[ci])}</span>}
                <span className="tgrid__resize" aria-hidden="true" onMouseDown={(e) => startResize(ci, e)} />
              </div>
            );
          })}
        </div>
        <div className="tgrid__body" style={{ height: virtPx, width: lefts.width }}>
          <div className="tgrid__rows" role="presentation" style={{ top: layerTop, width: lefts.width }}>
            {rowsOut}
          </div>
        </div>
        {total === 0 && <p className="tgrid__empty">No rows match. Change the filters or the search.</p>}
      </div>
      {ctx && columns[ctx.c] && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          label={`Cell in ${columns[ctx.c].name}`}
          title={columns[ctx.c].name}
          items={cellMenu(ctx.c, ctx.r)}
          onClose={closeCellMenu}
        />
      )}
    </div>
  );
};

/** Memoized: the view's own changes (a status line, the search being typed) do not draw the grid again. */
export const TableGrid = React.memo(TableGridView);

export default TableGrid;
