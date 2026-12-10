// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The summary of a caslib or compute library: what it is, the totals, and
 * every table in it with rows, columns, size and last change. The list
 * filters, sorts by any column, and grows as it scrolls (no pages); a table
 * name opens the table.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Loading } from '../common';
import { librarySummary, type LibrarySummary, type LibraryTable } from '../../api/tables/library';
import { libraryKey, libraryName, libraryPath, tableIn, type LibraryRef, type TableRef } from '../../utils/tables/tableKey';
import { copyCells } from '../../utils/tables/clipboard';
import { registerViewCache } from '../../utils/viewCaches';
import { formatBytes } from './format';
import { InMemoryBolt, ProviderBadge, SourceTypeIcon } from './tableIcons';
import { CodeModal } from './CodeModal';
import type { TableMeta } from './SourceTree';
import { isLoadedHere, onLoadedHere } from './loadedHere';

/** A listed table; `here` when it is loaded into this page's own CAS session only. */
type Row = LibraryTable & { here?: boolean };

const cache = new Map<string, LibrarySummary>();
registerViewCache('tablesLibraries', () => cache.clear());

const STEP = 200;

type SortCol = 'name' | 'rows' | 'columns' | 'size' | 'modified';

/** Facts the header already shows. */
const IN_HEADER = new Set(['Server', 'Compute context', 'Description', 'Path']);

const when = (d?: Date) => (d && !Number.isNaN(d.getTime()) ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

interface Props {
  library: LibraryRef;
  onOpenTable: (ref: TableRef, meta: TableMeta) => void;
}

export const LibraryView: React.FC<Props> = ({ library, onOpenTable }) => {
  const key = libraryKey(library);
  const [summary, setSummary] = useState<LibrarySummary | null>(() => cache.get(key) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const [find, setFind] = useState('');
  const [sort, setSort] = useState<{ col: SortCol; desc: boolean }>({ col: 'name', desc: false });
  const [shown, setShown] = useState(STEP);
  const [showCode, setShowCode] = useState(false);
  const [note, setNote] = useState('');
  const sentinel = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    if (fresh === 0 && cache.has(key)) return;
    let active = true;
    setError(null);
    setSummary(null);
    librarySummary(library)
      .then((s) => {
        cache.set(key, s);
        if (active) setSummary(s);
      })
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [library, key, fresh]);

  const isCas = library.provider === 'cas';
  // Tables loaded into this page's own CAS session count as loaded here.
  const [hereVersion, setHereVersion] = useState(0);
  useEffect(() => onLoadedHere(() => setHereVersion((n) => n + 1)), []);
  const tables = useMemo<Row[]>(() => {
    const t: Row[] = summary?.tables ?? [];
    if (!isCas) return t;
    return t.map((x) => (!x.loaded && isLoadedHere(tableIn(library, x.name)) ? { ...x, loaded: true, here: true } : x));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary, isCas, library, hereVersion]);
  const totals = useMemo(() => {
    const t = tables;
    const sum = (f: (x: LibraryTable) => number | undefined) => t.reduce((n, x) => n + (f(x) ?? 0), 0);
    const last = t.reduce<Date | undefined>((m, x) => (x.modified && (!m || x.modified > m) ? x.modified : m), undefined);
    return {
      tables: t.length + (summary?.more ?? 0),
      here: t.filter((x) => x.here).length,
      loaded: t.filter((x) => x.loaded).length,
      views: t.filter((x) => x.memtype === 'VIEW').length,
      rows: sum((x) => x.rows),
      rowsKnown: t.some((x) => x.rows !== undefined),
      size: sum((x) => x.size),
      sizeKnown: t.some((x) => x.size !== undefined),
      last,
    };
  }, [summary, tables]);

  const list = useMemo(() => {
    const needle = find.trim().toUpperCase();
    const t = tables.filter((x) => !needle || x.name.toUpperCase().includes(needle) || x.label?.toUpperCase().includes(needle));
    const val = (x: LibraryTable): number | string => {
      switch (sort.col) {
        case 'name': return x.name.toUpperCase();
        case 'rows': return x.rows ?? -1;
        case 'columns': return x.columns ?? -1;
        case 'size': return x.size ?? -1;
        case 'modified': return x.modified?.getTime() ?? -1;
      }
    };
    return [...t].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const c = typeof va === 'string' ? va.localeCompare(vb as string) : va - (vb as number);
      return sort.desc ? -c : c;
    });
  }, [tables, find, sort]);

  useEffect(() => setShown(STEP), [find, sort, summary]);

  // Endless list: the next rows render as the end comes into view.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const obs = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setShown((n) => n + STEP), { rootMargin: '300px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [list, shown]);

  const head = (col: SortCol, label: string, num = false) => (
    <th scope="col" aria-sort={sort.col === col ? (sort.desc ? 'descending' : 'ascending') : undefined} className={num ? 'tlib__num' : undefined}>
      <button type="button" className="tlib__sort" onClick={() => setSort((s) => ({ col, desc: s.col === col ? !s.desc : col !== 'name' }))}>
        {label}
        <span aria-hidden="true">{sort.col === col ? (sort.desc ? ' ▼' : ' ▲') : ''}</span>
      </button>
    </th>
  );

  const open = (t: LibraryTable) =>
    onOpenTable(tableIn(library, t.name), {
      loaded: t.loaded ?? true,
      sourceType: library.sourceType,
      sourceTableName: t.source,
      size: t.size,
      rowCount: t.rows,
      view: t.memtype === 'VIEW',
    });

  const copy = () => {
    if (!summary) return;
    const header = ['Table', ...(isCas ? ['Loaded'] : ['Type']), 'Rows', 'Columns', 'Size (bytes)', 'Last changed', ...(isCas ? ['Source'] : ['Label'])];
    const rows = list.map((t) => [
      t.name, isCas ? (t.loaded ? 'yes' : 'no') : t.memtype ?? '', t.rows ?? '', t.columns ?? '', t.size ?? '', when(t.modified), isCas ? t.source ?? '' : t.label ?? '',
    ]);
    void copyCells(header, rows).then((r) => setNote(r === 'failed' ? 'The clipboard refused the copy.' : `Copied ${rows.length.toLocaleString()} tables.`));
  };

  const name = libraryName(library);
  const factOf = (k: string) => summary?.facts.find(([f]) => f === k)?.[1];
  const description = (library.provider === 'cas' ? library.description : undefined) || factOf('Description');
  const path = factOf('Path');
  const props = (summary?.facts ?? []).filter(([k, v]) => !IN_HEADER.has(k) && v !== 'yes' && v !== 'no');
  const flags = (summary?.facts ?? []).filter(([k, v]) => !IN_HEADER.has(k) && (v === 'yes' || v === 'no'));
  const dash = <span className="tlib__none" title="Not known until the table is loaded">—</span>;

  return (
    <section className="tlib" aria-label={`Library ${name}`}>
      <header className="tview__head">
        <div className="tview__title">
          <h2 className="tview__name">{name}</h2>
          <ProviderBadge provider={library.provider} />
          <SourceTypeIcon type={library.sourceType} />
          <span className="tables-chip tables-chip--muted">library</span>
          <span className="tview__spacer" />
          <span className="tview__actions">
            <Button size="small" variant="tertiary" onClick={copy} disabled={!summary} title="Copy the table list for Excel or Teams">Copy list</Button>
            <Button size="small" variant="tertiary" onClick={() => setShowCode(true)} disabled={!summary}>Open as SAS code</Button>
            <Button size="small" variant="tertiary" onClick={() => setFresh((n) => n + 1)} title="Read the library again">Refresh</Button>
          </span>
        </div>
        <p className="tview__facts">
          <span>{libraryPath(library)}</span>
          {path && <span className="tlib__path" title={path}>{path}</span>}
        </p>
        {description && <p className="tlib__desc">{description}</p>}
      </header>

      {error && <Alert variant="error">The library could not be read: {error}</Alert>}
      {!summary && !error && <Loading message={isCas ? 'Reading the caslib…' : 'Reading the library in the compute session…'} />}

      {summary && (
        <div className="tlib__body">
          <div className="tlib__overview">
            <dl className="tlib__stats" aria-label="Totals">
              <div>
                <dt>{totals.tables === 1 ? 'Table' : 'Tables'}</dt>
                <dd>
                  {totals.tables.toLocaleString()}
                  {isCas && <span className="tlib__stat-sub"><InMemoryBolt /> {totals.loaded.toLocaleString()} loaded{totals.here ? `, ${totals.here.toLocaleString()} of them here` : ''}</span>}
                  {!isCas && totals.views > 0 && <span className="tlib__stat-sub">{totals.views.toLocaleString()} views</span>}
                </dd>
              </div>
              {totals.rowsKnown && (
                <div>
                  <dt>Rows{isCas ? ' (loaded tables)' : ''}</dt>
                  <dd>{totals.rows.toLocaleString()}</dd>
                </div>
              )}
              {totals.sizeKnown && (
                <div>
                  <dt>Size</dt>
                  <dd>{formatBytes(totals.size)}</dd>
                </div>
              )}
              {totals.last && (
                <div>
                  <dt>Last change</dt>
                  <dd className="tlib__stat-date">{when(totals.last)}</dd>
                </div>
              )}
            </dl>

            {(props.length > 0 || flags.length > 0) && (
              <section className="tlib__about" aria-labelledby={`${key}-about`}>
                <h3 id={`${key}-about`}>About the library</h3>
                {props.length > 0 && (
                  <dl className="tlib__props">
                    {props.map(([k, v], i) => (
                      <div key={`${k}-${i}`}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {flags.length > 0 && (
                  <ul className="tlib__flags" aria-label="Settings">
                    {flags.map(([k, v]) => (
                      <li key={k} className={v === 'yes' ? 'tlib__flag tlib__flag--on' : 'tlib__flag'}>
                        {v === 'yes' && <span aria-hidden="true">✓ </span>}{k}
                        <span className="sr-only">: {v}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>

          <section className="tlib__tables" aria-labelledby={`${key}-tables`}>
            <div className="tlib__bar">
              <h3 id={`${key}-tables`}>Tables</h3>
              <label className="sr-only" htmlFor={`${key}-find`}>Find a table in this library</label>
              <input
                id={`${key}-find`}
                type="search"
                className="sas-input tlib__find"
                placeholder="Find a table…"
                value={find}
                onChange={(e) => setFind(e.target.value)}
              />
              <span className="tstats__muted" role="status" aria-live="polite">
                {find ? `${list.length.toLocaleString()} of ${summary.tables.length.toLocaleString()}` : ''}
                {note ? ` ${note}` : ''}
              </span>
            </div>
            {summary.more > 0 && (
              <p className="tstats__muted">
                The first {summary.tables.length.toLocaleString()} tables are listed; {summary.more.toLocaleString()} more are in the caslib.
              </p>
            )}
            {list.length === 0 ? (
              <p className="tstats__muted">{summary.tables.length ? 'No table matches.' : 'This library has no tables.'}</p>
            ) : (
              <table className="tlib__table">
                <thead>
                  <tr>
                    {head('name', 'Table')}
                    {head('rows', 'Rows', true)}
                    {head('columns', 'Columns', true)}
                    {head('size', 'Size', true)}
                    {head('modified', 'Last changed')}
                    <th scope="col"><span className="tlib__th">{isCas ? 'Source file' : 'Label'}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {list.slice(0, shown).map((t) => {
                    const memory = isCas && t.loaded;
                    return (
                      <tr key={t.name} className={isCas && !t.loaded ? 'tlib__row--unloaded' : undefined}>
                        <th scope="row">
                          <button
                            type="button"
                            className={`tlib__open${memory ? ' tlib__open--memory' : ''}`}
                            onClick={() => open(t)}
                            title={`Open ${t.name}${t.here ? " (loaded into this page's own CAS session; others still see it as not loaded)" : memory ? ' (loaded in CAS memory)' : isCas ? ' (not loaded)' : ''}`}
                          >
                            <span className="tlib__bolt">{memory && <InMemoryBolt size={12} />}</span>
                            {t.name}
                            {memory && <span className="sr-only">, loaded</span>}
                          </button>
                          {isCas && !t.loaded && <span className="tlib__hint">not loaded</span>}
                          {t.here && <span className="tlib__hint">loaded here</span>}
                          {t.memtype === 'VIEW' && <span className="tlib__hint">view</span>}
                        </th>
                        <td className="tlib__num">{t.rows !== undefined ? t.rows.toLocaleString() : dash}</td>
                        <td className="tlib__num">{t.columns?.toLocaleString() ?? ''}</td>
                        <td className="tlib__num">{t.size !== undefined ? formatBytes(t.size) : ''}</td>
                        <td>{when(t.modified)}</td>
                        <td className="tlib__extra" title={(isCas ? t.source : t.label) ?? ''}>{isCas ? t.source ?? '' : t.label ?? ''}</td>
                      </tr>
                    );
                  })}
                  {shown < list.length && (
                    <tr ref={sentinel}>
                      <td colSpan={6} className="tstats__muted">Showing more as you scroll…</td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}
      {showCode && summary && <CodeModal title={`The library ${name} as SAS code`} code={summary.code} onClose={() => setShowCode(false)} />}
    </section>
  );
};

export default LibraryView;
