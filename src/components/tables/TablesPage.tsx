// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Tables: browse every CAS table (loaded or not) and every table the
 * compute session sees, and read their rows. The sources are on the left;
 * open tables are tabs on the right, named by the shortest qualifier that
 * tells same-named tables apart. The compute context is shown in the header
 * and can be changed there.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Button, Modal } from '../common';
import { PageHeader } from '../layout/Layout';
import {
  chooseContext, DEFAULT_CONTEXT_NAME, endComputeSession, listComputeContexts, onSessionStatus, pickContext,
  sessionStatus, warmUp, type ComputeContext, type SessionStatus,
} from '../../api/tables/computeViewer';
import { endCasViewerSessions } from '../../api/tables/casViewer';
import {
  displayNames, libraryKey, libraryName, libraryPath, tableKey, tablePath, type LibraryRef, type TableRef,
} from '../../utils/tables/tableKey';
import { LibraryView } from './LibraryView';
import { OpenTableContext } from './openTable';
import { SourceTree, type TableMeta } from './SourceTree';
import { TableView } from './TableView';
import { ProviderBadge } from './tableIcons';
import { touchRecent } from './tableLists';
import { registerViewCache } from '../../utils/viewCaches';
// The page's styles load with the page, not with the app.
import '../../styles/tables.css';

const MAX_OPEN = 8;

/** An open tab: a table, or the summary of a library. */
type OpenTable = { kind?: 'table'; ref: TableRef; meta: TableMeta } | { kind: 'library'; lib: LibraryRef };

const keyOf = (o: OpenTable) => (o.kind === 'library' ? libraryKey(o.lib) : tableKey(o.ref));
const isCompute = (o: OpenTable) => (o.kind === 'library' ? o.lib.provider : o.ref.provider) === 'compute';

// The open tables, kept for the next visit to the page (cleared on sign-out).
let pageMemo: { open: OpenTable[]; activeKey: string | null } | null = null;
registerViewCache('tablesOpenTabs', () => {
  pageMemo = null;
});

// Sessions are best-effort ended when the window goes; their idle timeouts end the rest.
let unloadHooked = false;
function hookUnload() {
  if (unloadHooked) return;
  unloadHooked = true;
  window.addEventListener('pagehide', () => {
    endComputeSession(true);
    endCasViewerSessions(true);
  });
}

const STATE_TEXT: Record<SessionStatus['state'], string> = {
  off: 'not started',
  starting: 'starting…',
  ready: 'ready',
  busy: 'busy',
  failed: 'failed',
};

export const TablesPage: React.FC = () => {
  const [compute, setCompute] = useState<SessionStatus>(sessionStatus());
  const [contexts, setContexts] = useState<ComputeContext[] | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState<string>('');
  const [open, setOpen] = useState<OpenTable[]>(() => pageMemo?.open ?? []);
  const [activeKey, setActiveKey] = useState<string | null>(() => pageMemo?.activeKey ?? null);

  useEffect(() => {
    pageMemo = { open, activeKey };
  }, [open, activeKey]);

  useEffect(() => onSessionStatus(setCompute), []);
  useEffect(hookUnload, []);

  // The compute context: the saved one, else SAS Studio compute context. The
  // session starts in the background so the Compute side is ready sooner.
  useEffect(() => {
    let active = true;
    listComputeContexts()
      .then((all) => {
        if (!active) return;
        setContexts(all);
        const c = sessionStatus().context ?? pickContext(all);
        if (c) {
          chooseContext(c);
          warmUp();
        }
      })
      .catch((e) => active && setContextError((e as Error).message));
    return () => {
      active = false;
    };
  }, []);

  const names = useMemo(() => {
    const n = displayNames(open.flatMap((o) => (o.kind === 'library' ? [] : [o.ref])));
    for (const o of open) if (o.kind === 'library') n.set(libraryKey(o.lib), libraryName(o.lib));
    return n;
  }, [open]);

  const openTab = (tab: OpenTable) => {
    const key = keyOf(tab);
    setOpen((list) => {
      if (list.some((o) => keyOf(o) === key)) return list;
      const next = [...list, tab];
      return next.length > MAX_OPEN ? next.slice(next.length - MAX_OPEN) : next;
    });
    setActiveKey(key);
  };

  const openTable = (ref: TableRef, meta: TableMeta) => {
    touchRecent(ref, meta);
    openTab({ ref, meta });
  };

  const openLibrary = (lib: LibraryRef) => openTab({ kind: 'library', lib });

  const closeTable = (key: string) => {
    const i = open.findIndex((o) => keyOf(o) === key);
    const next = open.filter((o) => keyOf(o) !== key);
    const nextActive = activeKey !== key ? activeKey : next.length ? keyOf(next[Math.min(i, next.length - 1)]) : null;
    setOpen(next);
    setActiveKey(nextActive);
    // The pressed control goes with the tab: focus the tab that is open now, or the tree's find box after the last one.
    const at = next.findIndex((o) => keyOf(o) === nextActive);
    requestAnimationFrame(() => document.getElementById(at >= 0 ? `tables-tab-${at}` : 'tables-tree-filter')?.focus());
  };

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const go = (j: number) => {
      const o = open[(j + open.length) % open.length];
      if (!o) return;
      setActiveKey(keyOf(o));
      requestAnimationFrame(() => document.getElementById(`tables-tab-${(j + open.length) % open.length}`)?.focus());
    };
    if (e.key === 'ArrowRight') go(i + 1);
    else if (e.key === 'ArrowLeft') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(open.length - 1);
    else if (e.key === 'Delete') closeTable(keyOf(open[i]));
    else return;
    e.preventDefault();
  };

  const applyContext = () => {
    const c = contexts?.find((x) => x.id === pick);
    setPicking(false);
    if (!c || c.id === compute.context?.id) return;
    // Compute tables of the old context close with it.
    setOpen((list) => list.filter((o) => !isCompute(o)));
    if (activeKey?.startsWith('compute:') || activeKey?.startsWith('lib:compute:')) setActiveKey(null);
    chooseContext(c);
    warmUp();
  };

  const chip = (
    <button
      type="button"
      className={`tables-session tables-session--${compute.state}`}
      onClick={() => {
        setPick(compute.context?.id ?? '');
        setPicking(true);
      }}
      title="The compute context the Compute tables are read in. Click to change it."
      disabled={!contexts}
    >
      <ProviderBadge provider="compute" />
      <span className="tables-session__name">{compute.context?.name ?? (contextError ? 'unavailable' : 'Loading contexts…')}</span>
      <span className="tables-session__state">{STATE_TEXT[compute.state]}</span>
    </button>
  );

  return (
    <div className="tables-page">
      <PageHeader title="Tables" subtitle="Browse CAS and Compute tables and read their rows." actions={chip} />
      {compute.message && (
        <p className="tables-page__note" role="status">
          {compute.message}
        </p>
      )}
      <OpenTableContext.Provider value={openTable}>
      <div className="tables-page__body">
        <aside className="tables-page__sources" aria-label="Sources">
          <SourceTree compute={compute} activeKey={activeKey} onOpen={openTable} onLibrary={openLibrary} />
        </aside>
        <div className="tables-page__main">
          {open.length === 0 ? (
            <div className="tables-page__empty">
              <h2>Open a table</h2>
              <p>
                Choose a table on the left. CAS servers list their caslibs, and the compute context lists the libraries its session sees.
                Tables that are not loaded into CAS are marked; you can load one into this page&rsquo;s own session to read it. Right-click a
                caslib or library for its summary.
              </p>
            </div>
          ) : (
            <>
              <div role="tablist" aria-label="Open tables" className="tables-tabs">
                {open.map((o, i) => {
                  const key = keyOf(o);
                  const selected = key === activeKey;
                  return (
                    <div key={key} className={`tables-tabs__tab${selected ? ' tables-tabs__tab--active' : ''}`}>
                      <button
                        type="button"
                        role="tab"
                        id={`tables-tab-${i}`}
                        aria-selected={selected}
                        aria-controls={`tables-panel-${i}`}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => setActiveKey(key)}
                        onKeyDown={(e) => onTabKey(e, i)}
                        title={o.kind === 'library' ? `Library ${libraryPath(o.lib)}` : tablePath(o.ref)}
                      >
                        <ProviderBadge provider={o.kind === 'library' ? o.lib.provider : o.ref.provider} compact />
                        {o.kind === 'library' && <span className="tables-tabs__lib" aria-hidden="true">▤</span>}
                        {names.get(key)}
                        {o.kind === 'library' && <span className="sr-only"> (library)</span>}
                      </button>
                      <button type="button" className="tables-tabs__close" aria-label={`Close ${names.get(key)}`} onClick={() => closeTable(key)}>
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
              {open.map((o, i) => {
                const key = keyOf(o);
                if (o.kind === 'library') {
                  return (
                    <div key={key} role="tabpanel" id={`tables-panel-${i}`} aria-labelledby={`tables-tab-${i}`} hidden={key !== activeKey} className="tables-page__panel tables-page__panel--scroll">
                      <LibraryView library={o.lib} onOpenTable={openTable} />
                    </div>
                  );
                }
                return (
                  <div key={key} role="tabpanel" id={`tables-panel-${i}`} aria-labelledby={`tables-tab-${i}`} hidden={key !== activeKey} className="tables-page__panel">
                    <TableView
                      table={o.ref}
                      meta={o.meta}
                      displayName={names.get(key) ?? o.ref.name}
                      onLoaded={() => setOpen((list) => list.map((x) => (x.kind !== 'library' && tableKey(x.ref) === key ? { ...x, meta: { ...x.meta, loaded: true } } : x)))}
                    />
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>
      </OpenTableContext.Provider>

      {picking && contexts && (
        <Modal
          title="Compute context for Tables"
          onClose={() => setPicking(false)}
          size="small"
          footer={
            <>
              <Button variant="secondary" onClick={() => setPicking(false)}>Cancel</Button>
              <Button onClick={applyContext} disabled={!pick}>Use this context</Button>
            </>
          }
        >
          <label htmlFor="tables-context" className="tables-field-label">Context</label>
          <select id="tables-context" className="sas-input" value={pick} onChange={(e) => setPick(e.target.value)}>
            {contexts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}{c.name === DEFAULT_CONTEXT_NAME ? ' (default)' : ''}
              </option>
            ))}
          </select>
          <p className="tables-field-hint">
            The Tables page reads Compute tables through one session in this context; it sees the libraries the context assigns.
            {compute.state !== 'off' && pick !== compute.context?.id
              ? ' Changing it ends the current session: WORK tables in it are lost, and open Compute tables close.'
              : ''}
          </p>
        </Modal>
      )}
    </div>
  );
};

export default TablesPage;
