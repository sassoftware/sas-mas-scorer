// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * One open table on the Tables page: what it is, its rows (filters, search,
 * sort, select, copy) and the downloads, and its Columns, Profile, Details
 * and Governance views. The catalog profile is read once here and shared by
 * every view: the Data tab uses it for the profile strip under the headers,
 * the filter suggestions and the statistics panel. A CAS table that is only
 * saved in its caslib can be loaded into the page's own CAS session (asked
 * first; nothing is promoted, no one else sees it).
 */

import React, { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Alert, Button, isAnyModalOpen, Loading, MenuButton, Modal, ProgressBar } from '../common';
import { lazyView } from '../common/lazyView';
import { forgetTable, readerFor, type RowQuery, type TableReader } from '../../api/tables/tableReader';
import { casLoadForViewer } from '../../api/tables/casViewer';
import type { TableRef } from '../../utils/tables/tableKey';
import { tablePath } from '../../utils/tables/tableKey';
import { andWhere, searchTerm, type GridColumn, type SortKey } from '../../utils/tables/where';
import { EMPTY_FILTER, itemText, whereOf, type FilterDraft, type FilterState } from '../../utils/tables/filterModel';
import { csvLines } from '../../utils/tables/clipboard';
import { saveBlobFile, saveTextBlob } from '../../utils/download';
import { formatBytes } from './format';
import { ProviderBadge, SourceTypeIcon } from './tableIcons';
import { TableGrid, type CopyFormat } from './TableGrid';
import { defaultTarget, targetProblem } from '../../utils/tables/dataStep';
import type { TableMeta } from './SourceTree';
import { forgetColumnStats } from './columnStatsCache';
import { isFavorite, onListsChange, toggleFavorite } from './tableLists';
import { governanceOf } from './governanceCache';
import type { Governance } from '../../api/tables/catalog';
import { num, str } from '../../api/tables/profile';
import { useCatalogProfile } from './useCatalogProfile';
import { useAnalysisRun } from './useAnalysisRun';
import { isLoadedHere, markLoadedHere } from './loadedHere';
import { FilterBuilder } from './FilterBuilder';
import { useFocusWhenShown } from './focus';
import { shownPrivacy } from './profile/model';
import { ClassificationChip, CompletenessBar, GovernanceLink, PRIVACY_LEGEND, PrivacyBadge, privacyText } from './catalogBits';
import { textWidth } from '../../utils/tables/textWidth';

type ViewTab = 'data' | 'columns' | 'profile' | 'details' | 'governance';
const VIEW_TABS: Array<{ id: ViewTab; label: string }> = [
  { id: 'data', label: 'Data' },
  { id: 'columns', label: 'Columns' },
  { id: 'profile', label: 'Profile' },
  { id: 'details', label: 'Details' },
  { id: 'governance', label: 'Governance' },
];

interface Props {
  table: TableRef;
  meta: TableMeta;
  displayName: string;
  /** Told when the table was loaded into memory here. */
  onLoaded?: () => void;
}

// The other tabs load when first opened, so opening a table reads only what
// the Data tab needs. They stay mounted once opened; memoized, so what changes
// on the Data tab (the search being typed, the selection, a status line) does
// not draw a hidden tab again.
const ColumnsPanel = React.memo(lazyView(() => import('./ColumnsPanel').then((m) => ({ default: m.ColumnsPanel }))));
const DetailsPanel = React.memo(lazyView(() => import('./DetailsPanel').then((m) => ({ default: m.DetailsPanel }))));
const GovernancePanel = React.memo(lazyView(() => import('./GovernancePanel').then((m) => ({ default: m.GovernancePanel }))));
const ProfilePanel = React.memo(lazyView(() => import('./ProfilePanel').then((m) => ({ default: m.ProfilePanel }))));
const ColumnStatsPanel = lazyView(() => import('./ColumnStatsPanel').then((m) => ({ default: m.ColumnStatsPanel })));
const loadingTab = <Loading message="Loading…" />;

const DOWNLOAD_CHUNK = 2000;
/** The privacy mark in the profile strip, with its gap. */
const STRIP_MARK_W = 22;
/** Widest a column is made for its classification; longer ones end in "…" (the tooltip has it in full). */
const STRIP_MAX_W = 220;
/** The privacy badge in words, in the strip, with a few pixels spare (an emoji mark can draw wider than measured). */
const privacyW = (v: string) => textWidth(privacyText(v), 10) + 18;
/** The narrowest completeness bar, with its percentage. */
const barMin = () => 20 + 4 + textWidth('100%', 10);
/** Byte order mark, so Excel reads the CSV as UTF-8. */
const BOM = String.fromCharCode(0xfeff);
const DOWNLOAD_CAPS = [10_000, 100_000, 1_000_000];
/** Excel's limit below the header row. */
const XLSX_ROWS = 1_048_575;
type DownloadFormat = 'csv' | 'xlsx';
/** Remembers whether the profile strip shows under the headers. */
const STRIP_KEY = 'tables.profileStrip';

function readStrip(): boolean {
  try {
    return localStorage.getItem(STRIP_KEY) !== 'off';
  } catch {
    return true;
  }
}

export const TableView: React.FC<Props> = ({ table, meta, displayName, onLoaded }) => {
  const gridId = useId().replace(/:/g, '');
  const [version, setVersion] = useState(0);
  const reader = useMemo(() => readerFor(table), [table, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const [favorite, setFavorite] = useState(() => isFavorite(table));
  useEffect(() => onListsChange(() => setFavorite(isFavorite(table))), [table]);

  /** Reads the table again: columns, count and rows. */
  const refresh = () => {
    forgetTable(table);
    forgetColumnStats(table);
    setAllRows(null);
    setVersion((v) => v + 1);
  };
  const [loaded, setLoaded] = useState(() => meta.loaded || isLoadedHere(table));
  const [columns, setColumns] = useState<GridColumn[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTER);
  const [editRequest, setEditRequest] = useState<{ column: string; key: number } | null>(null);
  const [search, setSearch] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [sort, setSort] = useState<SortKey[]>([]);
  const [showLabels, setShowLabels] = useState(false);
  const [strip, setStrip] = useState(readStrip);
  const [total, setTotal] = useState<number | null>(null);
  const [allRows, setAllRows] = useState<number | null>(null);
  const [countError, setCountError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [copyRequest, setCopyRequest] = useState(0);
  const [copyAs, setCopyAs] = useState<CopyFormat>('cells');
  const [dataStep, setDataStep] = useState<{ target: string; source: string; whole: boolean }>(() => ({
    target: defaultTarget(table.name), source: tablePath(table), whole: false,
  }));
  /** The DATA step dialog: the table name being typed. */
  const [askStep, setAskStep] = useState<string | null>(null);
  const copy = (as: CopyFormat) => {
    setCopyAs(as);
    setCopyRequest((n) => n + 1);
  };
  const [selRows, setSelRows] = useState(0);
  const [selCols, setSelCols] = useState(0);
  const oneCell = selRows <= 1 && selCols <= 1;
  const [askLoad, setAskLoad] = useState(false);
  const [loading, setLoading] = useState(false);
  const [download, setDownload] = useState<null | { cap: number; format: DownloadFormat; done: number; total: number; running: boolean; error?: string }>(null);
  const stopDownload = useRef(false);
  const [tab, setTab] = useState<ViewTab>('data');
  const [visited, setVisited] = useState<Set<ViewTab>>(() => new Set(['data']));
  const [statsCol, setStatsCol] = useState<GridColumn | null>(null);
  const [governance, setGovernance] = useState<Governance | null>(null);
  const [govError, setGovError] = useState<string | null>(null);
  const [govRead, setGovRead] = useState(0);
  const [profileFocus, setProfileFocus] = useState<string | null>(null);
  const catalog = useCatalogProfile(table, governance);

  const openTab = useCallback((t: ViewTab) => {
    setTab(t);
    setVisited((v) => (v.has(t) ? v : new Set([...v, t])));
  }, []);

  /** The Profile tab, on one column when a name is given. */
  const openProfileColumn = useCallback((name?: string) => {
    if (name) setProfileFocus(name);
    openTab('profile');
  }, [openTab]);

  // Full screen: the view fills the app window (the sidebar and the table tree
  // are covered). Escape leaves it, unless a dialog, a menu or a field has it.
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isAnyModalOpen()) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [role="menu"], [role="listbox"], [aria-expanded="true"]')) return;
      setFull(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [full]);

  // What full screen covers cannot be focused or read either. Up to the level
  // inside the layout only: the app's dialogs and the download fallback sit
  // beside the layout, and other dialogs under body, and all stay usable.
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const layout = sectionRef.current?.closest('.sas-layout');
    if (!full || !layout) return;
    const covered: Element[] = [];
    for (let el: Element | null = sectionRef.current; el && el !== layout; el = el.parentElement) {
      for (const sib of el.parentElement?.children ?? []) if (sib !== el && !sib.hasAttribute('inert')) covered.push(sib);
    }
    for (const el of covered) el.setAttribute('inert', '');
    return () => covered.forEach((el) => el.removeAttribute('inert'));
  }, [full]);

  /** After a change to the catalog record: read it and its profile again. */
  const reloadCatalog = catalog.reload;
  const govChanged = useCallback(() => {
    setGovRead((n) => n + 1);
    reloadCatalog();
  }, [reloadCatalog]);
  // A new catalog analysis, shared by the Profile and Governance tabs.
  const analysis = useAnalysisRun(table, govChanged);
  const openStatsFromColumns = useCallback((c: GridColumn) => {
    setStatsCol(c);
    openTab('data');
  }, [openTab]);
  const profileFocusHandled = useCallback(() => setProfileFocus(null), []);
  const openGovernanceTab = useCallback(() => openTab('governance'), [openTab]);

  // The catalog record is read in the background once the rows show, so the
  // Columns and Governance tabs open at once.
  useEffect(() => {
    if (!columns) return;
    let active = true;
    const go = () => {
      governanceOf(table, govRead > 0)
        .then((g) => active && (setGovernance(g), setGovError(null)))
        .catch((e) => active && setGovError((e as Error).message));
    };
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (govRead > 0 || !idle) go();
    else idle(go);
    return () => {
      active = false;
    };
  }, [table, columns, govRead]);

  // Columns, once the table can be read.
  useEffect(() => {
    if (!loaded) return;
    let active = true;
    setColumns(null);
    setError(null);
    reader
      .columns()
      .then((c) => active && setColumns(c))
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [reader, loaded]);

  const filterWhere = useMemo(() => (columns ? whereOf(filters, columns) : ''), [filters, columns]);
  const where = useMemo(() => (columns ? andWhere(filterWhere, searchTerm(search, columns)) : ''), [filterWhere, search, columns]);
  const query = useMemo<RowQuery>(() => ({ where, sort }), [where, sort]);

  // The count under the filter; the unfiltered count once.
  const counted = useRef<{ reader: TableReader; columns: GridColumn[]; where: string } | null>(null);
  useEffect(() => {
    if (!columns) return;
    let active = true;
    // A new sort leaves the same rows, so their number stays.
    const c = counted.current;
    if (!c || c.reader !== reader || c.columns !== columns || c.where !== where) setTotal(null);
    counted.current = { reader, columns, where };
    setCountError(null);
    reader
      .count(query)
      .then((n) => {
        if (!active) return;
        setTotal(n);
        if (!where) setAllRows(n);
      })
      .catch((e) => active && setCountError((e as Error).message));
    return () => {
      active = false;
    };
  }, [reader, columns, query, where]);

  useEffect(() => {
    if (!columns || allRows !== null || !where) return;
    reader.count({ where: '', sort: [] }).then(setAllRows).catch(() => undefined);
  }, [reader, columns, allRows, where]);

  /** Adds a filter from a menu or the statistics. */
  const addFilter = useCallback((d: FilterDraft) => {
    if (!columns) return;
    setFilters((s) => ({ ...s, items: [...s.items, { ...d, id: s.items.reduce((m, i) => Math.max(m, i.id), 0) + 1 }] }));
    setStatus(`Filter added: ${itemText(d, columns)}.`);
  }, [columns]);

  /** Rows a filter WHERE clause would leave, with the search: the filter editor's live count. */
  const countFor = useCallback(
    (fw: string, signal: AbortSignal) => (columns ? reader.countPreview(andWhere(fw, searchTerm(search, columns)), signal) : Promise.resolve(0)),
    [reader, search, columns],
  );

  /** The profile strip of a column: completeness, classification and privacy from the catalog; nothing without a profile. */
  // Line one: completeness, then the privacy badge: in words when the column
  // has room for them, else its icon alone (one size), so it is never cut
  // short. Line two: the classification, which the column is made wide
  // enough for (within limits; past them it ends in "…").
  const stripFor = useCallback((c: GridColumn, width: number): React.ReactNode => {
    const at = catalog.latest;
    const x = at?.columns.get(c.name.toUpperCase())?.attributes;
    if (!at || !x) return null;
    const cls = catalog.classification(c.name);
    const privacy = shownPrivacy(catalog, c.name, x);
    const marked = !!privacy && privacy !== 'none' && privacy !== 'notSensitive';
    const words = marked && width - 18 >= barMin() + 4 + privacyW(privacy);
    const badge = !marked ? 0 : words ? privacyW(privacy) + 4 : STRIP_MARK_W;
    return (
      <>
        <span className="tgrid__strip-row">
          <CompletenessBar
            rows={num(at.table.rowCount)} missing={num(x.missingCount)} blank={num(x.blankValueCount)} percent={num(x.completenessPercent)}
            width={Math.max(20, width - 64 - badge)}
          />
          {marked && <PrivacyBadge value={privacy} iconOnly={!words} />}
        </span>
        <span className="tgrid__strip-row">
          <ClassificationChip link={cls} fallbackId={cls ? undefined : str(x.semanticTypeId) || undefined} />
        </span>
      </>
    );
  }, [catalog]);
  /** How wide a column's strip wants to be: its classification in full, or the completeness bar and the privacy badge in words. */
  const stripWidthFor = useCallback((c: GridColumn): number => {
    const x = catalog.latest?.columns.get(c.name.toUpperCase())?.attributes;
    if (!x) return 0;
    const cls = catalog.classification(c.name);
    const label = cls?.label ?? str(x.semanticTypeId);
    const chip = label ? textWidth(`${cls?.userAssigned ? '✎ ' : ''}${label}`, 10) + 12 : 0;
    const privacy = shownPrivacy(catalog, c.name, x);
    const marked = !!privacy && privacy !== 'none' && privacy !== 'notSensitive';
    const bar = barMin() + (marked ? 4 + privacyW(privacy) : 0);
    return Math.min(STRIP_MAX_W, Math.max(chip, bar) + 18);
  }, [catalog]);

  /** Closes the statistics and gives the focus to the grid beside them. */
  const dataRef = useRef<HTMLDivElement>(null);
  const gridEl = () => dataRef.current?.querySelector<HTMLElement>('[role="grid"]');
  const closeStats = () => {
    gridEl()?.focus({ preventScroll: true });
    setStatsCol(null);
  };

  /** The grid's callbacks, kept the same between renders so the grid is not drawn again. */
  const onAddFilterColumn = useCallback((column: string) => setEditRequest({ column, key: Date.now() }), []);
  const onGridSelection = useCallback((r: number, c: number) => {
    setSelRows(r);
    setSelCols(c);
  }, []);

  const toggleStrip = (on: boolean) => {
    setStrip(on);
    try {
      localStorage.setItem(STRIP_KEY, on ? 'on' : 'off');
    } catch {
      // Not remembered where storage is blocked.
    }
  };

  // The row search runs when typing pauses, or at once on Enter.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchDraft), 700);
    return () => clearTimeout(t);
  }, [searchDraft]);

  // The Load button goes once the table is loaded; the grid that replaces it gets the focus.
  const focusGrid = useFocusWhenShown(gridEl);

  const doLoad = async () => {
    setAskLoad(false);
    if (table.provider !== 'cas' || !meta.sourceTableName) return;
    setLoading(true);
    try {
      await casLoadForViewer(table.server, table.caslib, table.name, meta.sourceTableName);
      forgetTable(table);
      setLoaded(true);
      focusGrid();
      markLoadedHere(table);
      onLoaded?.();
      setStatus(`${table.name} is loaded into this page's CAS session.`);
    } catch (e) {
      setError(`The table could not be loaded: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  };

  const runDownload = async (cap: number, format: DownloadFormat) => {
    if (!columns) return;
    const want = Math.min(cap, total ?? cap, format === 'xlsx' ? XLSX_ROWS : Infinity);
    stopDownload.current = false;
    setDownload({ cap, format, done: 0, total: want, running: true });
    // Each block is written into the file as it arrives (CSV encoded to bytes,
    // XLSX as sheet XML), so a large download does not hold every row as text.
    const header = columns.map((c) => (showLabels && c.label ? c.label : c.name));
    const file = `${table.name}.${format}`;
    let done = 0;
    try {
      const xlsx = format === 'xlsx' ? new (await import('../../utils/tables/xlsx')).XlsxWriter(table.name, header, columns.map((c) => c.kind === 'num')) : null;
      const enc = new TextEncoder();
      const parts: BlobPart[] = xlsx ? [] : [enc.encode(`${BOM}${csvLines([header])}`)];
      for (let start = 0; start < want; start += DOWNLOAD_CHUNK) {
        if (stopDownload.current) break;
        const block = await reader.rows(query, start, Math.min(DOWNLOAD_CHUNK, want - start), columns);
        if (xlsx) xlsx.add(block);
        else if (block.length) parts.push(enc.encode(`\r\n${csvLines(block)}`));
        done += block.length;
        setDownload((d) => d && { ...d, done });
        if (block.length === 0) break;
      }
      if (xlsx) {
        if (!saveBlobFile(xlsx.finish(), file)) throw new Error('Downloads are blocked where the app runs here. Download CSV instead; it can be copied.');
      } else {
        await saveTextBlob(new Blob(parts, { type: 'text/csv;charset=utf-8' }), file);
      }
      setDownload(null);
      setStatus(`Saved ${done.toLocaleString()} rows as ${file}${stopDownload.current ? ' (stopped early)' : ''}.`);
    } catch (e) {
      setDownload((d) => d && { ...d, running: false, error: (e as Error).message });
    }
  };

  const typeLabel = meta.sourceType;
  const filtered = !!where;

  return (
    <section ref={sectionRef} className={`tview${full ? ' tview--full' : ''}`} aria-label={`Table ${displayName}`}>
      <header className="tview__head">
        <div className="tview__title">
          <h2 className="tview__name">{displayName}</h2>
          <ProviderBadge provider={table.provider} />
          {typeLabel && <SourceTypeIcon type={typeLabel} />}
          {!loaded && <span className="tables-chip tables-chip--muted">not loaded</span>}
          {meta.view && <span className="tables-chip">view</span>}
          <span className="tview__spacer" />
          <span className="tview__actions">
          <button
            type="button"
            className={`tview__fav${favorite ? ' tview__fav--on' : ''}`}
            aria-pressed={favorite}
            onClick={() => setFavorite(toggleFavorite(table, { ...meta, loaded }))}
            title={favorite ? 'Remove from favorites' : 'Add to favorites'}
          >
            <span aria-hidden="true">{favorite ? '★' : '☆'}</span> Favorite
          </button>
          {loaded && (
            <Button size="small" variant="tertiary" onClick={refresh} title="Read the columns, count and rows again">
              Refresh
            </Button>
          )}
          <GovernanceLink instanceId={governance?.table?.id} />
          <Button
            size="small"
            variant="tertiary"
            aria-pressed={full}
            onClick={() => setFull((f) => !f)}
            title={full ? 'Back to the normal layout (Esc)' : 'Fill the window with this table (Esc to leave)'}
          >
            <span aria-hidden="true">{full ? '⤡ ' : '⤢ '}</span>{full ? 'Exit full screen' : 'Full screen'}
          </Button>
          </span>
        </div>
        <p className="tview__facts">
          <span>{tablePath(table)}</span>
          {allRows !== null && <span>{allRows.toLocaleString()} rows</span>}
          {columns && <span>{columns.length.toLocaleString()} columns</span>}
          {meta.size !== undefined && <span>{formatBytes(meta.size)}</span>}
          {meta.sourceTableName && <span>source {meta.sourceTableName}</span>}
        </p>
      </header>

      {!loaded && (
        <div className="tview__notice">
          <Alert variant="info" title="This table is not loaded into memory">
            It is saved in its caslib as {meta.sourceTableName ?? 'a source table'}
            {meta.size !== undefined ? ` (${formatBytes(meta.size)})` : ''}. To read its rows, load it into this page&rsquo;s own CAS
            session: no one else sees it, nothing is promoted, and it goes when the session ends.
          </Alert>
          <div>
            <Button onClick={() => setAskLoad(true)} loading={loading} disabled={!meta.sourceTableName || table.provider !== 'cas'}>
              Load into memory…
            </Button>
          </div>
        </div>
      )}

      {error && <Alert variant="error">{error}</Alert>}

      {loaded && !columns && !error && <Loading message="Reading the columns…" />}

      {loaded && columns && (
        <>
          <div role="tablist" aria-label="Table views" className="tview__tabs" onKeyDown={(e) => {
            const i = VIEW_TABS.findIndex((v) => v.id === tab);
            const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? VIEW_TABS.length - 1 : -2;
            if (j === -2) return;
            e.preventDefault();
            const next = VIEW_TABS[(j + VIEW_TABS.length) % VIEW_TABS.length];
            openTab(next.id);
            document.getElementById(`${gridId}-vt-${next.id}`)?.focus();
          }}>
            {VIEW_TABS.map((v) => (
              <button
                key={v.id}
                id={`${gridId}-vt-${v.id}`}
                type="button"
                role="tab"
                aria-selected={tab === v.id}
                aria-controls={`${gridId}-vp-${v.id}`}
                tabIndex={tab === v.id ? 0 : -1}
                className={`tview__tab${tab === v.id ? ' tview__tab--active' : ''}`}
                onClick={() => openTab(v.id)}
              >
                {v.label}
                {v.id === 'governance' && governance?.table && (governance.tableTerms.length + governance.tags.length) > 0 && (
                  <span className="tview__tab-count">{governance.tableTerms.length + governance.tags.length}</span>
                )}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`${gridId}-vp-data`} aria-labelledby={`${gridId}-vt-data`} hidden={tab !== 'data'} className="tview__panel">
          <FilterBuilder
            idBase={gridId}
            columns={columns}
            state={filters}
            onChange={(next, said) => {
              setFilters(next);
              setStatus(said);
            }}
            catalog={catalog}
            countFor={countFor}
            editRequest={editRequest}
            search={
              <div className="tview__search">
                <label htmlFor={`${gridId}-search`}>Search rows</label>
                <input
                  id={`${gridId}-search`}
                  type="search"
                  className="sas-input"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setSearch(searchDraft);
                    if (e.key === 'Escape' && searchDraft) {
                      e.preventDefault();
                      setSearchDraft('');
                      setSearch('');
                    }
                  }}
                  placeholder="Text in any text column"
                  aria-describedby={`${gridId}-search-hint`}
                />
                <span id={`${gridId}-search-hint`} className="sr-only">Finds rows where a text column contains the text, case ignored. Escape clears it.</span>
                <span className="tview__search-hint" aria-live="polite">
                  {search && searchTerm(search, columns) === null
                    ? 'The table has no text column to search.'
                    : search
                      ? total === null ? 'Searching…' : `${total.toLocaleString()} row${total === 1 ? '' : 's'} contain “${search}”, marked below`
                      : ''}
                </span>
              </div>
            }
          />

          <div className="tview__bar">
            <span className="tview__count" aria-live="polite">
              {countError
                ? `Rows could not be counted: ${countError}`
                : total === null
                  ? 'Counting rows…'
                  : filtered
                    ? `${total.toLocaleString()} of ${allRows?.toLocaleString() ?? '…'} rows match`
                    : `${total.toLocaleString()} rows`}
            </span>
            {sort.length > 0 && (
              <span className="tview__sorts">
                Sorted by{' '}
                {sort.map((s, i) => (
                  <span key={s.column} className="tables-chip">
                    {s.column} {s.descending ? '▼' : '▲'}
                    <button type="button" aria-label={`Remove the sort on ${s.column}`} onClick={() => setSort(sort.filter((_, k) => k !== i))}>
                      ×
                    </button>
                  </span>
                ))}
              </span>
            )}
            <span className="tview__spacer" />
            <label className="tview__check">
              <input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} />
              Show labels
            </label>
            <label className="tview__check" title={`Completeness, privacy (${PRIVACY_LEGEND}) and classification from the catalog profile, under each header. Hover a mark for its details.`}>
              <input type="checkbox" checked={strip} onChange={(e) => toggleStrip(e.target.checked)} />
              Profile strip
            </label>
            <Button size="small" variant="secondary" onClick={() => copy('cells')} title="Copies the selected cells (Ctrl+C in the grid)">
              Copy{selRows > 1 ? ` ${selRows.toLocaleString()} rows` : ''}
            </Button>
            <MenuButton
              label="Copy as"
              ariaLabel="Copy the selected cells as"
              alignEnd
              items={[
                { id: 'cells', label: 'Cells for Excel and Teams', description: 'Ctrl+C', onSelect: () => copy('cells') },
                { id: 'csv', label: 'CSV text', onSelect: () => copy('csv') },
                { id: 'markdown', label: 'Markdown table', description: 'For wikis, tickets and chats', onSelect: () => copy('markdown') },
                {
                  id: 'datastep', label: 'SAS DATA step (DATALINES)…', description: 'Recreates the rows as a table, WORK.' + dataStep.target.split('.').pop() + ' by default',
                  onSelect: () => setAskStep(dataStep.target),
                },
              ]}
            />
            <Button size="small" variant="secondary" onClick={() => setDownload({ cap: 100_000, format: 'xlsx', done: 0, total: 0, running: false })} disabled={total === 0}>
              Download…
            </Button>
          </div>

          <div ref={dataRef} className="tview__data">
          <TableGrid
            gridId={gridId}
            reader={reader}
            columns={columns}
            query={query}
            total={total}
            showLabels={showLabels}
            onSort={setSort}
            onFilter={addFilter}
            onAddFilter={onAddFilterColumn}
            onOpenProfile={openProfileColumn}
            strip={strip ? stripFor : undefined}
            stripWidth={strip ? stripWidthFor : undefined}
            highlight={search}
            onStatus={setStatus}
            onSelection={onGridSelection}
            copyRequest={copyRequest}
            copyAs={copyAs}
            dataStep={dataStep}
            onColumnStats={setStatsCol}
          />
          {statsCol && (
            <Suspense fallback={null}>
              <ColumnStatsPanel
                table={table}
                column={statsCol}
                where={where}
                catalog={catalog}
                onClose={closeStats}
                onFilter={addFilter}
                onOpenProfile={openProfileColumn}
                onStatus={setStatus}
              />
            </Suspense>
          )}
          </div>
          <p className="tview__hint">
            Scroll on: rows are fetched as you go. Click a header to sort (Shift+click adds a key). Right-click a header or a cell (or press
            Shift+F10) for quick filters and more. Select cells by dragging, Shift+click or Shift+arrows, and add more with Ctrl+click; Ctrl+C
            copies them for Excel and Teams. Missing values show as <span className="tgrid__miss">∅ missing</span>.
          </p>
          </div>

          {visited.has('columns') && (
            <div role="tabpanel" id={`${gridId}-vp-columns`} aria-labelledby={`${gridId}-vt-columns`} hidden={tab !== 'columns'} className="tview__panel">
              <Suspense fallback={loadingTab}>
                <ColumnsPanel
                  table={table}
                  columns={columns}
                  where={where}
                  governance={governance}
                  catalog={catalog}
                  onOpenStats={openStatsFromColumns}
                  onOpenProfile={openProfileColumn}
                />
              </Suspense>
            </div>
          )}
          {visited.has('profile') && (
            <div role="tabpanel" id={`${gridId}-vp-profile`} aria-labelledby={`${gridId}-vt-profile`} hidden={tab !== 'profile'} className="tview__panel tview__panel--scroll">
              <Suspense fallback={loadingTab}>
                <ProfilePanel
                  table={table}
                  governance={governance}
                  loadError={govError}
                  catalog={catalog}
                  focusColumn={profileFocus}
                  onFocusHandled={profileFocusHandled}
                  onOpenGovernance={openGovernanceTab}
                  analysis={analysis}
                  onChanged={govChanged}
                />
              </Suspense>
            </div>
          )}
          {visited.has('details') && (
            <div role="tabpanel" id={`${gridId}-vp-details`} aria-labelledby={`${gridId}-vt-details`} hidden={tab !== 'details'} className="tview__panel tview__panel--scroll">
              <Suspense fallback={loadingTab}>
                <DetailsPanel table={table} catalog={catalog} governance={governance} />
              </Suspense>
            </div>
          )}
          {visited.has('governance') && (
            <div role="tabpanel" id={`${gridId}-vp-governance`} aria-labelledby={`${gridId}-vt-governance`} hidden={tab !== 'governance'} className="tview__panel tview__panel--scroll">
              <Suspense fallback={loadingTab}>
                <GovernancePanel table={table} governance={governance} loadError={govError} catalog={catalog} onChanged={govChanged} analysis={analysis} onOpenColumn={openProfileColumn} />
              </Suspense>
            </div>
          )}
        </>
      )}

      <p className="sr-only" role="status" aria-live="polite">{status}</p>
      {status && <p className="tview__status">{status}</p>}

      {askLoad && (
        <Modal
          title={`Load ${table.name} into memory?`}
          onClose={() => setAskLoad(false)}
          size="small"
          footer={
            <>
              <Button variant="secondary" onClick={() => setAskLoad(false)}>Cancel</Button>
              <Button onClick={() => void doLoad()}>Load</Button>
            </>
          }
        >
          <p>
            {meta.sourceTableName}
            {meta.size !== undefined ? `, ${formatBytes(meta.size)} on disk,` : ''} is loaded into this page&rsquo;s CAS session. It uses
            CAS memory until you sign out or the session ends after 30 idle minutes. Nothing is promoted or shared.
          </p>
        </Modal>
      )}

      {askStep !== null && (() => {
        const problem = targetProblem(askStep);
        const go = () => {
          if (problem) return;
          setDataStep({ target: askStep.trim(), source: tablePath(table), whole: oneCell });
          setAskStep(null);
          copy('datastep');
        };
        return (
          <Modal
            title="Copy as a SAS DATA step"
            onClose={() => setAskStep(null)}
            size="small"
            footer={
              <>
                <Button variant="secondary" onClick={() => setAskStep(null)}>Cancel</Button>
                <Button onClick={go} disabled={!!problem}>Copy</Button>
              </>
            }
          >
            <form
              className="tview__step"
              onSubmit={(e) => {
                e.preventDefault();
                go();
              }}
            >
              <p>
                {oneCell
                  ? `Every column and every row ${filtered || sort.length ? 'as filtered and sorted now' : ''} (up to 50,000)`
                  : `The ${selRows.toLocaleString()} selected row${selRows === 1 ? '' : 's'} and ${selCols} column${selCols === 1 ? '' : 's'}`}
                {' '}become a DATA step with DATALINES. It defines each column&rsquo;s type, length, format and label, and writes the values
                as stored, so the formats show them as here. Run it in SAS Studio or any SAS session.
              </p>
              <label htmlFor={`${gridId}-step-target`}>Create the table as</label>
              <input
                id={`${gridId}-step-target`}
                className="sas-input"
                value={askStep}
                onChange={(e) => setAskStep(e.target.value)}
                spellCheck={false}
                autoFocus
                aria-invalid={!!problem}
                aria-describedby={problem ? `${gridId}-step-problem` : undefined}
              />
              {problem && <p id={`${gridId}-step-problem`} className="tview__step-problem">{problem}</p>}
              {oneCell && <p className="tview__step-note">To copy only some rows or columns, select them first (Ctrl+click adds more).</p>}
            </form>
          </Modal>
        );
      })()}

      {download && (
        <Modal
          title={`Download ${table.name}`}
          onClose={() => {
            stopDownload.current = true;
            setDownload(null);
          }}
          size="small"
          footer={
            download.running ? (
              <Button variant="secondary" onClick={() => { stopDownload.current = true; }}>Stop and save what is read</Button>
            ) : (
              <>
                <Button variant="secondary" onClick={() => setDownload(null)}>Cancel</Button>
                <Button onClick={() => void runDownload(download.cap, download.format)}>Download</Button>
              </>
            )
          }
        >
          {download.running ? (
            <ProgressBar value={download.done} max={Math.max(1, download.total)} phase="Reading rows…" count={`${download.done.toLocaleString()} of ${download.total.toLocaleString()}`} />
          ) : (
            <>
              <p>
                {filtered || sort.length ? 'The rows as filtered and sorted now' : 'All rows'}, every column, formatted as shown
                {showLabels ? ', with column labels as headers' : ''}.
                {download.format === 'xlsx' ? ' Plain numbers become Excel numbers; dates, currency and text stay as shown.' : ''}
                {total !== null ? ` ${total.toLocaleString()} rows.` : ''}
              </p>
              <fieldset className="tview__caps">
                <legend>Format</legend>
                <label>
                  <input type="radio" name={`${gridId}-fmt`} checked={download.format === 'xlsx'} onChange={() => setDownload({ ...download, format: 'xlsx' })} />
                  Excel workbook (.xlsx)
                </label>
                <label>
                  <input type="radio" name={`${gridId}-fmt`} checked={download.format === 'csv'} onChange={() => setDownload({ ...download, format: 'csv' })} />
                  CSV (.csv, UTF-8)
                </label>
              </fieldset>
              <fieldset className="tview__caps">
                <legend>At most</legend>
                {DOWNLOAD_CAPS.map((c) => (
                  <label key={c} title={download.format === 'xlsx' && c > XLSX_ROWS ? `Excel holds ${XLSX_ROWS.toLocaleString()} rows; the rest are left out` : undefined}>
                    <input type="radio" name={`${gridId}-cap`} checked={download.cap === c} onChange={() => setDownload({ ...download, cap: c })} />
                    {c.toLocaleString()} rows
                  </label>
                ))}
              </fieldset>
              {download.error && <Alert variant="error">{download.error}</Alert>}
            </>
          )}
        </Modal>
      )}
    </section>
  );
};

export default TableView;
