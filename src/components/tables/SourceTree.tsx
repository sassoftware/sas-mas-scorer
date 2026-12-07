// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The sources tree of the Tables page: every CAS server with its caslibs and
 * their tables (loaded and not loaded), and the compute context with its
 * libraries and their tables. Levels load when opened; long lists load the
 * next block as they are scrolled (no pages). Keyboard: the ARIA tree
 * pattern (arrows, Home/End, type-ahead, Enter opens a table).
 *
 * Above the sources: tables found in SAS Information Catalog for the text
 * typed in the box, then the favorite and the recently opened tables. The
 * tree keeps what it has listed when the page is left, so coming back is
 * instant.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  casTableEntry, listCasServers, listCaslibs, listCasTables,
} from '../../api/tables/casViewer';
import { searchTables, type FoundTable } from '../../api/tables/catalog';
import { favorites, onListsChange, recent, type ListedTable } from './tableLists';
import { registerViewCache } from '../../utils/viewCaches';
import {
  libraryEngine, listComputeTables, listLibraries, type SessionStatus,
} from '../../api/tables/computeViewer';
import type { TableRef } from '../../utils/tables/tableKey';
import { tableKey, tablePath } from '../../utils/tables/tableKey';
import { ProviderBadge, SourceTypeIcon, TableIcon } from './tableIcons';

const BLOCK = 200;

type NodeKind = 'group' | 'server' | 'caslib' | 'context' | 'library' | 'table';

const GROUP_FOUND = 'group:found';
const GROUP_FAV = 'group:fav';
const GROUP_RECENT = 'group:recent';

interface TreeNode {
  id: string;
  kind: NodeKind;
  label: string;
  parent: string | null;
  level: number;
  /** Caslib type or library engine, for the icon. */
  sourceType?: string;
  description?: string;
  /** Tables: loaded in CAS (always true for Compute). */
  loaded?: boolean;
  view?: boolean;
  /** A short second label (the library of a listed table). */
  hint?: string;
  /** Tables: what the open call needs. */
  ref?: TableRef;
  meta?: TableMeta;
}

/** What the tree knows of a table when it is opened. */
export interface TableMeta {
  loaded: boolean;
  sourceType?: string;
  sourceTableName?: string;
  size?: number;
  rowCount?: number;
  view?: boolean;
}

interface Branch {
  children: string[];
  total: number | null;
  loading: boolean;
  error?: string;
}

interface Props {
  compute: SessionStatus;
  activeKey: string | null;
  onOpen: (ref: TableRef, meta: TableMeta) => void;
}

// What the tree has listed, kept while the app runs (cleared on sign-out).
interface Memo {
  nodes: Map<string, TreeNode>;
  roots: string[];
  branches: Record<string, Branch>;
  expanded: Set<string>;
  focusId: string | null;
  contextId: string | null;
}
let memo: Memo | null = null;
registerViewCache('tablesSourceTree', () => {
  memo = null;
});

type Row =
  | { kind: 'node'; node: TreeNode; setSize: number; posInSet: number }
  | { kind: 'status'; id: string; level: number; text: string; error?: boolean; parent: string }
  | { kind: 'more'; id: string; level: number; parent: string };

export const SourceTree: React.FC<Props> = ({ compute, activeKey, onOpen }) => {
  const nodes = useRef(memo?.nodes ?? new Map<string, TreeNode>());
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const [roots, setRoots] = useState<string[]>(() => memo?.roots ?? []);
  const [rootError, setRootError] = useState<string | null>(null);
  const [branches, setBranches] = useState<Record<string, Branch>>(() => memo?.branches ?? {});
  const branchesRef = useRef(branches);
  branchesRef.current = branches;
  const [expanded, setExpanded] = useState<Set<string>>(() => memo?.expanded ?? new Set([GROUP_FOUND, GROUP_FAV, GROUP_RECENT]));
  const [focusId, setFocusId] = useState<string | null>(() => memo?.focusId ?? null);
  const [filter, setFilter] = useState('');
  const memoContext = useRef<string | null>(memo?.contextId ?? null);
  const [lists, setLists] = useState<{ fav: ListedTable[]; recent: ListedTable[] }>(() => ({ fav: favorites(), recent: recent() }));
  const [found, setFound] = useState<{ q: string; items: FoundTable[] | null; error?: string } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => onListsChange(() => setLists({ fav: favorites(), recent: recent() })), []);

  // Keep what is listed for the next visit.
  useEffect(() => {
    memo = { nodes: nodes.current, roots, branches, expanded, focusId, contextId: memoContext.current };
  }, [roots, branches, expanded, focusId]);
  const treeRef = useRef<HTMLUListElement>(null);
  const typeahead = useRef({ text: '', at: 0 });

  const put = (n: TreeNode) => {
    nodes.current.set(n.id, n);
    return n.id;
  };

  // Roots: the CAS servers, then the compute context.
  const contextId = compute.context?.id ?? null;
  const contextName = compute.context?.name ?? '';
  useEffect(() => {
    let active = true;
    listCasServers()
      .then((servers) => {
        if (!active) return;
        const ids = servers.map((s) =>
          put({ id: `cas:${s.name}`, kind: 'server', label: s.name, parent: null, level: 1, description: s.description }),
        );
        setRoots((r) => [...ids, ...r.filter((id) => id.startsWith('compute:'))]);
        setFocusId((f) => f ?? ids[0] ?? null);
      })
      .catch((e) => active && setRootError(`CAS servers could not be listed: ${(e as Error).message}`));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!contextId) return;
    const id = put({ id: `compute:${contextId}`, kind: 'context', label: contextName, parent: null, level: 1 });
    setRoots((r) => [...r.filter((x) => !x.startsWith('compute:')), id]);
    if (memoContext.current === contextId) return;
    memoContext.current = contextId;
    // A new context: its levels start over.
    setBranches((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith('compute:'))));
    setExpanded((e) => new Set([...e].filter((k) => !k.startsWith('compute:'))));
  }, [contextId, contextName]);

  // Tables found in the catalog for the text in the box.
  const needleRaw = filter.trim();
  useEffect(() => {
    if (needleRaw.length < 2) {
      setFound(null);
      return;
    }
    let active = true;
    const t = setTimeout(() => {
      setFound({ q: needleRaw, items: null });
      searchTables(needleRaw)
        .then((items) => active && setFound({ q: needleRaw, items }))
        .catch((e) => active && setFound({ q: needleRaw, items: [], error: (e as Error).message }));
    }, 400);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [needleRaw]);

  // The group nodes and their tables.
  const groups = useMemo(() => {
    const out: Array<{ id: string; children: string[]; status?: string; error?: boolean }> = [];
    const listed = (gid: string, t: ListedTable) =>
      put({
        id: `${gid}/${t.key}`, kind: 'table', label: t.ref.name, parent: gid, level: 2, loaded: t.meta.loaded,
        view: t.meta.view, hint: t.ref.provider === 'cas' ? t.ref.caslib : t.ref.libref, description: tablePath(t.ref),
        ref: t.ref, meta: t.meta,
      });
    if (found) {
      put({ id: GROUP_FOUND, kind: 'group', label: `Found in the catalog for “${found.q}”`, parent: null, level: 1 });
      const children = (found.items ?? []).flatMap((f) => {
        const ref: TableRef | null =
          f.provider === 'cas'
            ? { provider: 'cas', server: f.source, caslib: f.library, name: f.name }
            : contextId
              ? { provider: 'compute', contextId, contextName, libref: f.library, name: f.name }
              : null;
        if (!ref) return [];
        return [listed(GROUP_FOUND, { key: tableKey(ref), ref, meta: { loaded: true, rowCount: f.rowCount }, at: 0 })];
      });
      out.push({
        id: GROUP_FOUND,
        children,
        status: found.error
          ? `The catalog could not be searched: ${found.error}`
          : !found.items ? 'Searching…' : children.length === 0 ? 'Nothing found' : undefined,
        error: !!found.error,
      });
    }
    if (lists.fav.length) {
      put({ id: GROUP_FAV, kind: 'group', label: 'Favorites', parent: null, level: 1 });
      out.push({ id: GROUP_FAV, children: lists.fav.map((t) => listed(GROUP_FAV, t)) });
    }
    if (lists.recent.length) {
      put({ id: GROUP_RECENT, kind: 'group', label: 'Recent', parent: null, level: 1 });
      out.push({ id: GROUP_RECENT, children: lists.recent.map((t) => listed(GROUP_RECENT, t)) });
    }
    return out;
  }, [found, lists, contextId, contextName]);

  const setBranch = (id: string, b: Partial<Branch>) =>
    setBranches((all) => {
      const prev: Branch = all[id] ?? { children: [], total: null, loading: false };
      return { ...all, [id]: { ...prev, ...b } };
    });

  /** Loads the first or next block of a node's children. */
  const loadChildren = useCallback(async (id: string) => {
    const node = nodes.current.get(id);
    const current = branchesRef.current[id];
    if (!node || current?.loading) return;
    if (current && current.total !== null && current.children.length >= current.total) return;
    const start = current?.children.length ?? 0;
    setBranch(id, { loading: true, error: undefined });
    try {
      let ids: string[] = [];
      let total: number | null = null;
      if (node.kind === 'server') {
        const libs = await listCaslibs(node.label);
        ids = libs.map((l) =>
          put({
            id: `${id}/${l.name}`, kind: 'caslib', label: l.name, parent: id, level: 2,
            sourceType: l.type, description: l.description,
          }),
        );
        total = ids.length;
      } else if (node.kind === 'caslib') {
        const server = nodes.current.get(node.parent!)!.label;
        const page = await listCasTables(server, node.label, start, BLOCK);
        ids = page.items.map((t) =>
          put({
            id: `${id}/${t.name}`, kind: 'table', label: t.name, parent: id, level: 3, loaded: t.loaded,
            ref: { provider: 'cas', server, caslib: node.label, name: t.name },
            meta: { loaded: t.loaded, sourceType: node.sourceType, sourceTableName: t.sourceTableName, size: t.size, rowCount: t.rowCount },
          }),
        );
        total = page.total;
      } else if (node.kind === 'context') {
        const libs = await listLibraries();
        ids = libs.map((l) => put({ id: `${id}/${l.libref}`, kind: 'library', label: l.libref, parent: id, level: 2 }));
        total = ids.length;
        // Engines for the icons, a few at a time, after the list shows.
        void (async () => {
          for (const lid of ids) {
            const n = nodes.current.get(lid);
            if (!n) continue;
            const engine = await libraryEngine(n.label).catch(() => undefined);
            if (engine) {
              n.sourceType = engine;
              bump();
            }
          }
        })();
      } else if (node.kind === 'library') {
        const ctx = nodes.current.get(node.parent!)!;
        const page = await listComputeTables(node.label, start, BLOCK);
        ids = page.items.map((t) =>
          put({
            id: `${id}/${t.name}`, kind: 'table', label: t.name, parent: id, level: 3, loaded: true,
            view: String(t.type).toUpperCase() === 'VIEW',
            ref: { provider: 'compute', contextId: ctx.id.slice('compute:'.length), contextName: ctx.label, libref: node.label, name: t.name },
            meta: { loaded: true, sourceType: node.sourceType, view: String(t.type).toUpperCase() === 'VIEW' },
          }),
        );
        total = page.total;
      }
      setBranches((all) => {
        const prev = all[id] ?? { children: [], total: null, loading: false };
        return { ...all, [id]: { children: [...prev.children, ...ids], total, loading: false } };
      });
    } catch (e) {
      setBranch(id, { loading: false, error: (e as Error).message });
    }
  }, [bump]);

  const toggle = useCallback((id: string, open?: boolean) => {
    setExpanded((e) => {
      const next = new Set(e);
      const willOpen = open ?? !e.has(id);
      if (willOpen) next.add(id);
      else next.delete(id);
      return next;
    });
    if ((open ?? !expanded.has(id)) && !branchesRef.current[id] && !id.startsWith('group:')) void loadChildren(id);
  }, [expanded, loadChildren]);

  // The visible rows, flattened.
  const needle = filter.trim().toUpperCase();
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const byGroup = new Map(groups.map((g) => [g.id, g]));
    const walk = (ids: string[]) => {
      const shown = ids.filter((cid) => {
        const n = nodes.current.get(cid);
        return !needle || n?.kind !== 'table' || n.parent === GROUP_FOUND || n.label.toUpperCase().includes(needle);
      });
      shown.forEach((cid, i) => {
        const n = nodes.current.get(cid);
        if (!n) return;
        out.push({ kind: 'node', node: n, setSize: shown.length, posInSet: i + 1 });
        if (n.kind === 'table' || !expanded.has(cid)) return;
        const g = byGroup.get(cid);
        if (g) {
          walk(g.children);
          if (g.status) out.push({ kind: 'status', id: `${cid}#s`, level: 2, text: g.status, error: g.error, parent: cid });
          return;
        }
        const b = branches[cid];
        if (n.kind === 'context' && compute.state === 'starting' && !b?.children.length) {
          out.push({ kind: 'status', id: `${cid}#s`, level: n.level + 1, text: 'Starting the compute session… (about 15 seconds)', parent: cid });
        }
        if (!b) return;
        walk(b.children);
        if (b.error) out.push({ kind: 'status', id: `${cid}#e`, level: n.level + 1, text: b.error, error: true, parent: cid });
        else if (b.loading) out.push({ kind: 'status', id: `${cid}#l`, level: n.level + 1, text: b.children.length ? 'Loading more…' : 'Loading…', parent: cid });
        else if (b.total !== null && b.children.length < b.total) out.push({ kind: 'more', id: `${cid}#m`, level: n.level + 1, parent: cid });
        else if (b.children.length === 0) out.push({ kind: 'status', id: `${cid}#0`, level: n.level + 1, text: n.kind === 'server' ? 'No caslibs' : 'No tables', parent: cid });
      });
    };
    walk([...groups.map((g) => g.id), ...roots]);
    return out;
  }, [roots, branches, expanded, needle, compute.state, groups]);

  // Endless scrolling: the "more" row loads the next block when it comes into view.
  useEffect(() => {
    const root = treeRef.current?.parentElement;
    if (!root) return;
    const obs = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const parent = (e.target as HTMLElement).dataset.parent;
        if (e.isIntersecting && parent) void loadChildren(parent);
      }
    }, { root, rootMargin: '200px' });
    root.querySelectorAll('[data-more]').forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, [rows, loadChildren]);

  const nodeRows = rows.filter((r): r is Extract<Row, { kind: 'node' }> => r.kind === 'node');
  const focusIndex = nodeRows.findIndex((r) => r.node.id === focusId);

  const focusRow = (id: string) => {
    setFocusId(id);
    requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus());
  };

  const open = (n: TreeNode) => {
    if (n.kind !== 'table' || !n.ref || !n.meta) {
      toggle(n.id);
      return;
    }
    const ref = n.ref;
    const meta = n.meta;
    // A listed or found CAS table: whether it is loaded now is asked first.
    if (n.parent?.startsWith('group:') && ref.provider === 'cas') {
      setOpening(n.id);
      casTableEntry(ref.server, ref.caslib, ref.name)
        .then((e) => {
          if (!e) {
            n.description = `${tablePath(ref)} is no longer in its caslib.`;
            n.hint = 'not found';
            bump();
            return;
          }
          onOpen(ref, { ...meta, loaded: e.loaded, sourceTableName: e.sourceTableName, size: e.size, rowCount: e.rowCount });
        })
        .catch(() => onOpen(ref, meta))
        .finally(() => setOpening(null));
      return;
    }
    onOpen(ref, meta);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const cur = nodeRows[focusIndex]?.node;
    if (!cur) return;
    const go = (i: number) => {
      const r = nodeRows[Math.max(0, Math.min(nodeRows.length - 1, i))];
      if (r) focusRow(r.node.id);
    };
    switch (e.key) {
      case 'ArrowDown': go(focusIndex + 1); break;
      case 'ArrowUp': go(focusIndex - 1); break;
      case 'Home': go(0); break;
      case 'End': go(nodeRows.length - 1); break;
      case 'ArrowRight':
        if (cur.kind === 'table') break;
        if (!expanded.has(cur.id)) toggle(cur.id, true);
        else go(focusIndex + 1);
        break;
      case 'ArrowLeft':
        if (cur.kind !== 'table' && expanded.has(cur.id)) toggle(cur.id, false);
        else if (cur.parent) focusRow(cur.parent);
        break;
      case 'Enter':
      case ' ':
        open(cur);
        break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const now = Date.now();
          const t = typeahead.current;
          t.text = now - t.at < 700 ? t.text + e.key.toUpperCase() : e.key.toUpperCase();
          t.at = now;
          const after = [...nodeRows.slice(focusIndex + 1), ...nodeRows.slice(0, focusIndex + 1)];
          const hit = after.find((r) => r.node.label.toUpperCase().startsWith(t.text));
          if (hit) focusRow(hit.node.id);
          break;
        }
        return;
    }
    e.preventDefault();
  };

  const nodeIcon = (n: TreeNode) => {
    switch (n.kind) {
      case 'group': return null;
      case 'server': return <ProviderBadge provider="cas" />;
      case 'context': return <ProviderBadge provider="compute" />;
      case 'caslib':
      case 'library': return <SourceTypeIcon type={n.sourceType} />;
      case 'table': return <TableIcon loaded={n.loaded} view={n.view} />;
    }
  };

  return (
    <div className="tables-tree">
      <div className="tables-tree__filter">
        <label className="sr-only" htmlFor="tables-tree-filter">Find a table: filters the listed tables and searches the catalog</label>
        <input
          id="tables-tree-filter"
          type="search"
          className="sas-input"
          placeholder="Find a table…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      {rootError && <p className="tables-tree__error" role="alert">{rootError}</p>}
      <div className="tables-tree__scroll">
        <ul ref={treeRef} role="tree" aria-label="Sources and tables" className="tables-tree__list" onKeyDown={onKeyDown}>
          {rows.map((r) => {
            if (r.kind === 'status') {
              return (
                <li key={r.id} role="none" className={`tables-tree__status${r.error ? ' tables-tree__status--error' : ''}`} style={{ paddingLeft: `${r.level * 14}px` }}>
                  {r.text}
                  {r.error && (
                    <button type="button" className="tables-link" onClick={() => { setBranch(r.parent, { error: undefined }); void loadChildren(r.parent); }}>
                      Try again
                    </button>
                  )}
                </li>
              );
            }
            if (r.kind === 'more') {
              return (
                <li key={r.id} role="none" data-more="1" data-parent={r.parent} className="tables-tree__status" style={{ paddingLeft: `${r.level * 14}px` }}>
                  Loading more as you scroll…
                </li>
              );
            }
            const n = r.node;
            const isOpen = expanded.has(n.id);
            const b = branches[n.id];
            const active = n.ref && activeKey === tableKey(n.ref);
            const count = n.kind !== 'table' && b?.total !== null && b?.total !== undefined ? b.total : null;
            return (
              <li
                key={n.id}
                data-id={n.id}
                role="treeitem"
                aria-level={n.level}
                aria-setsize={r.setSize}
                aria-posinset={r.posInSet}
                aria-expanded={n.kind === 'table' ? undefined : isOpen}
                aria-selected={active ? true : undefined}
                tabIndex={n.id === (focusId ?? nodeRows[0]?.node.id) ? 0 : -1}
                className={`tables-tree__item tables-tree__item--${n.kind}${active ? ' tables-tree__item--active' : ''}`}
                style={{ paddingLeft: `${(n.level - 1) * 14 + 4}px` }}
                onClick={() => { setFocusId(n.id); open(n); }}
                onFocus={() => setFocusId(n.id)}
                title={n.description || (n.kind === 'table' && !n.loaded ? `${n.label} (not loaded)` : n.label)}
              >
                <span className="tables-tree__twisty" aria-hidden="true">{n.kind === 'table' ? '' : isOpen ? '▾' : '▸'}</span>
                {nodeIcon(n)}
                <span className="tables-tree__label">{n.label}</span>
                {n.hint && <span className="tables-tree__hint">{n.hint}</span>}
                {n.kind === 'table' && !n.loaded && !n.parent?.startsWith('group:') && <span className="tables-tree__hint">not loaded</span>}
                {opening === n.id && <span className="tables-tree__hint">opening…</span>}
                {count !== null && <span className="tables-tree__count">{count.toLocaleString()}</span>}
                {n.kind === 'context' && compute.state !== 'ready' && compute.state !== 'off' && (
                  <span className="tables-tree__hint">{compute.state === 'busy' ? 'busy' : compute.state === 'starting' ? 'starting…' : 'failed'}</span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {needle && <p className="tables-tree__note">The sources are filtered by the tables listed so far; the catalog search at the top covers every table the catalog knows.</p>}
    </div>
  );
};

export default SourceTree;
