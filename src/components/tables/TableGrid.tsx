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

const colWidth = (c: GridColumn, showLabel: boolean) => {
  const head = (showLabel && c.label ? c.label : c.name).length;
  const body = c.kind === 'num' ? 10 : Math.min(c.length ?? 12, 40);
  return Math.max(70, Math.min(320, Math.max(head, body) * 8 + 28));
};

export const TableGrid: React.FC<Props> = ({
  gridId, reader, columns, query, total, showLabels, onSort, onFilter, onAddFilter, onOpenProfile, strip, highlight, onStatus, onSelection, copyRequest,
  copyAs = 'cells', dataStep, onColumnStats,
}) => {
  const headH = HEADER_H + (showLabels && columns.some((c) => c.label && c.label !== c.name) ? SUB_H : 0) + (strip ? STRIP_H : 0);
  const [ctx, setCtx] = useState<{ x: number; y: number; r: number; c: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewH, setViewH] = useState(400);
  const [blocks, setBlocks] = useState<Map<number, string[][]>>(new Map());
  const [failed, setFailed] = useState<string | null>(null);
  const inflight = useRef(new Set<number>());
  const generation = useRef(0);
  const [widths, setWidths] = useState<number[]>(() => columns.map((c) => colWidth(c, showLabels)));
  const [active, setActive] = useState({ r: 0, c: 0 });
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  /** Ranges added before the current one with Ctrl+click. */
  const [ranges, setRanges] = useState<Selection[]>([]);
  const dragging = useRef(false);

  useEffect(() => setWidths(columns.map((c) => colWidth(c, showLabels))), [columns, showLabels]);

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
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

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
          const centre = b;
          const far = [...next.keys()].sort((x, y) => Math.abs(y - centre) - Math.abs(x - centre));
          for (const k of far.slice(0, next.size - MAX_BLOCKS)) next.delete(k);
        }
        return next;
      });
    } catch (e) {
      if (gen === generation.current) setFailed((e as Error).message);
    } finally {
      inflight.current.delete(b);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reader, queryKey]);

  // Fetch the blocks in view, and the next one ahead of the scroll.
  useEffect(() => {
    if (failed) return;
    const fromB = Math.floor(first / BLOCK);
    const toB = Math.floor((last + BLOCK / 2) / BLOCK);
    for (let b = fromB; b <= toB; b += 1) {
      if (rowCount > 0 && b * BLOCK >= rowCount && !atLeast) break;
      if (!blocks.has(b)) void fetchBlock(b);
    }
    if (blocks.size === 0 && rowCount === 0 && total === null) void fetchBlock(0);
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
        for (let blk = Math.floor(a / BLOCK); blk <= Math.floor(b / BLOCK); blk += 1) {
          if (!blocks.has(blk) && !extra.has(blk)) extra.set(blk, await reader.rows(query, blk * BLOCK, BLOCK, columns));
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
    if (at && at.c >= 0) setActive(at);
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
    const move = (ev: MouseEvent) => setWidths((ws) => ws.map((w, k) => (k === i ? Math.max(48, w0 + ev.clientX - x0) : w)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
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

  const headerMenu = (c: GridColumn): MenuItem[] => [
    ...(onColumnStats ? [{ id: 'stats', label: 'Column statistics', description: 'On the rows the filter keeps', onSelect: () => onColumnStats(c) }] : []),
    ...(onOpenProfile ? [{ id: 'profile', label: 'Open the full profile', description: 'The catalog\u2019s profile of the column', onSelect: () => onOpenProfile(c.name) }] : []),
    { id: 'asc', label: 'Sort ascending', onSelect: () => onSort([{ column: c.name, descending: false }]) },
    { id: 'desc', label: 'Sort descending', onSelect: () => onSort([{ column: c.name, descending: true }]) },
    { id: 'add', label: 'Add as next sort key', description: 'Up to 3 keys', onSelect: () => onSort(nextSort(query.sort, c.name, true)), disabled: query.sort.length >= 3 && !sortOf(c.name) },
    { id: 'clear', label: 'Clear the sort', onSelect: () => onSort([]), disabled: query.sort.length === 0 },
    ...filterItems(columns.indexOf(c), active.r),
    {
      id: 'select', label: 'Select the column', group: 'Select', onSelect: () => selectColumn(columns.indexOf(c), false),
    },
    {
      id: 'addcol', label: 'Add the column to the selection', description: 'Ctrl+click the header', group: 'Select',
      onSelect: () => selectColumn(columns.indexOf(c), true),
    },
  ];

  const inSel = (r: number, c: number) => allSel.some((s) => r >= s.r0 && r <= s.r1 && c >= s.c0 && c <= s.c1);
  const cellId = (r: number, c: number) => `${gridId}-r${r}-c${c}`;

  const rowsOut: React.ReactNode[] = [];
  for (let r = first; r <= last && r < rowCount; r += 1) {
    const top = scrollTop + (r * ROW_H - offset);
    const loaded = blocks.get(Math.floor(r / BLOCK))?.[r % BLOCK];
    if (!loaded && !atLeast && exactFromBlocks !== null && r >= exactFromBlocks) break;
    rowsOut.push(
      <div key={r} role="row" aria-rowindex={r + 2} className={`tgrid__row${r % 2 ? ' tgrid__row--odd' : ''}`} style={{ top, width: lefts.width }}>
        <div role="rowheader" className="tgrid__num" data-r={r} data-c={-1} style={{ width: NUM_W }}>
          {(r + 1).toLocaleString()}
        </div>
        {columns.map((c, ci) => {
          const v = loaded?.[ci];
          const isActive = active.r === r && active.c === ci;
          const miss = v !== undefined && isMissingShown(c, v);
          return (
            <div
              key={c.name}
              id={cellId(r, ci)}
              role="gridcell"
              aria-colindex={ci + 2}
              aria-selected={inSel(r, ci) || undefined}
              data-r={r}
              data-c={ci}
              className={`tgrid__cell${c.kind === 'num' ? ' tgrid__cell--num' : ''}${inSel(r, ci) ? ' tgrid__cell--sel' : ''}${isActive ? ' tgrid__cell--active' : ''}${v === undefined ? ' tgrid__cell--pending' : ''}`}
              style={{ left: lefts.out[ci], width: widths[ci] }}
              title={v && v.length > 30 ? v : undefined}
            >
              {v === undefined ? '' : miss ? (
                <span className="tgrid__miss"><span aria-hidden="true">∅ </span>missing</span>
              ) : highlight && c.kind === 'char' ? marked(v, highlight) : v}
            </div>
          );
        })}
      </div>,
    );
  }

  return (
    <div className="tgrid-wrap">
      {failed && (
        <div className="tgrid__failed" role="alert">
          The rows could not be read: {failed}{' '}
          <button type="button" className="tables-link" onClick={() => { setFailed(null); setBlocks(new Map()); generation.current += 1; }}>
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
        aria-activedescendant={rowCount > 0 && active.r >= first && active.r <= last ? cellId(active.r, active.c) : undefined}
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
          {columns.map((c, ci) => {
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
          {rowsOut}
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

export default TableGrid;
