// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The sources tree of the Tables page: every CAS server with its caslibs and
 * their tables (loaded and not loaded), and the compute context with its
 * libraries and their tables. Levels load when opened; long lists load the
 * next block as they are scrolled (no pages). Keyboard: the ARIA tree
 * pattern (arrows, Home/End, type-ahead, Enter opens a table).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  listCasServers, listCaslibs, listCasTables,
} from '../../api/tables/casViewer';
import {
  libraryEngine, listComputeTables, listLibraries, type SessionStatus,
} from '../../api/tables/computeViewer';
import type { TableRef } from '../../utils/tables/tableKey';
import { tableKey } from '../../utils/tables/tableKey';
import { ProviderBadge, SourceTypeIcon, TableIcon } from './tableIcons';

const BLOCK = 200;

type NodeKind = 'server' | 'caslib' | 'context' | 'library' | 'table';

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

type Row =
  | { kind: 'node'; node: TreeNode; setSize: number; posInSet: number }
  | { kind: 'status'; id: string; level: number; text: string; error?: boolean; parent: string }
  | { kind: 'more'; id: string; level: number; parent: string };

export const SourceTree: React.FC<Props> = ({ compute, activeKey, onOpen }) => {
  const nodes = useRef(new Map<string, TreeNode>());
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const [roots, setRoots] = useState<string[]>([]);
  const [rootError, setRootError] = useState<string | null>(null);
  const [branches, setBranches] = useState<Record<string, Branch>>({});
  const branchesRef = useRef(branches);
  branchesRef.current = branches;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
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
    // A new context: its levels start over.
    setBranches((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith('compute:'))));
    setExpanded((e) => new Set([...e].filter((k) => !k.startsWith('compute:'))));
  }, [contextId, contextName]);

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
    if ((open ?? !expanded.has(id)) && !branchesRef.current[id]) void loadChildren(id);
  }, [expanded, loadChildren]);

  // The visible rows, flattened.
  const needle = filter.trim().toUpperCase();
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const walk = (ids: string[]) => {
      const shown = ids.filter((cid) => {
        const n = nodes.current.get(cid);
        return !needle || n?.kind !== 'table' || n.label.toUpperCase().includes(needle);
      });
      shown.forEach((cid, i) => {
        const n = nodes.current.get(cid);
        if (!n) return;
        out.push({ kind: 'node', node: n, setSize: shown.length, posInSet: i + 1 });
        if (n.kind === 'table' || !expanded.has(cid)) return;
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
    walk(roots);
    return out;
  }, [roots, branches, expanded, needle, compute.state]);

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
    if (n.kind === 'table' && n.ref && n.meta) onOpen(n.ref, n.meta);
    else toggle(n.id);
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
        <label className="sr-only" htmlFor="tables-tree-filter">Filter the listed tables by name</label>
        <input
          id="tables-tree-filter"
          type="search"
          className="sas-input"
          placeholder="Filter listed tables…"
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
                {n.kind === 'table' && !n.loaded && <span className="tables-tree__hint">not loaded</span>}
                {count !== null && <span className="tables-tree__count">{count.toLocaleString()}</span>}
                {n.kind === 'context' && compute.state !== 'ready' && compute.state !== 'off' && (
                  <span className="tables-tree__hint">{compute.state === 'busy' ? 'busy' : compute.state === 'starting' ? 'starting…' : 'failed'}</span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {needle && <p className="tables-tree__note">The filter covers the tables listed so far. Open or scroll a library to list more.</p>}
    </div>
  );
};

export default SourceTree;
