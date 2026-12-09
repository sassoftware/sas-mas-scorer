// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Glossary terms on the Tables page. A term chip shows a short card on hover
 * or keyboard focus (definition, type, status, parent, how often it is used)
 * and opens the full details on click: the path from the top of the
 * glossary, the definition and every attribute (custom ones under their term
 * type's labels), the parent and child terms, related terms, and the tables
 * and columns the term is assigned to. Terms inside the details open in
 * place, with Back to return.
 */

import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, IconButton, Loading, Modal } from '../common';
import { catalogTermFor, termAssets, type TermAsset, type TermRef } from '../../api/tables/catalog';
import {
  glossaryTerm,
  glossaryTermFor,
  termAncestors,
  termChildren,
  termRelations,
  termType,
  type GlossaryTerm,
  type TermRelation,
  type TermType,
} from '../../api/tables/glossary';
import { casTableEntry } from '../../api/tables/casViewer';
import { sessionStatus } from '../../api/tables/computeViewer';
import type { TableRef } from '../../utils/tables/tableKey';
import { formatWhen } from './format';
import { CloseIcon } from './tableIcons';
import type { TableMeta } from './SourceTree';

/** Opens a table in a tab of the Tables page (given by the page). */
export const OpenTableContext = createContext<((ref: TableRef, meta: TableMeta) => void) | null>(null);

const PEEK_DELAY_MS = 350;
const HIDE_DELAY_MS = 200;
const CHILD_PAGE = 100;

const catalogKey = (t: TermRef) => ({
  catalogId: t.termId,
  name: t.name,
  termTypeId: t.termTypeId,
  created: t.created,
});

const directionText = (d?: string) =>
  !d ? '' : /bidirectional/i.test(d) ? 'both ways' : /out|source|from/i.test(d) ? 'from this term' : /in|target|to/i.test(d) ? 'to this term' : d;

/** Status chip of a term (Published, Draft, …). */
const TermStatus: React.FC<{ status?: string; draft?: boolean }> = ({ status, draft }) => (
  <>
    {status && <span className={`tables-chip tterm__status tterm__status--${status.toLowerCase().replace(/\W+/g, '-')}`}>{status}</span>}
    {draft && status?.toLowerCase() !== 'draft' && <span className="tables-chip tterm__status tterm__status--draft">Draft</span>}
  </>
);

// --- The hover card ---

const TermPeek: React.FC<{
  id: string;
  term: TermRef;
  anchor: DOMRect;
  onEnter: () => void;
  onLeave: () => void;
}> = ({ id, term, anchor, onEnter, onLeave }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [g, setG] = useState<GlossaryTerm | null | undefined>(undefined);
  const [parent, setParent] = useState<string>('');
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    let active = true;
    glossaryTermFor(catalogKey(term))
      .then(async (x) => {
        if (!active) return;
        setG(x);
        if (x?.parentId) {
          const p = await glossaryTerm(x.parentId).catch(() => null);
          if (active && p) setParent(p.name);
        }
      })
      .catch(() => active && setG(null));
    return () => {
      active = false;
    };
  }, [term]);

  // Below the chip, or above it when there is no room; kept on screen.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    const below = anchor.bottom + 6;
    const top = below + h > window.innerHeight - 8 && anchor.top - h - 6 > 8 ? anchor.top - h - 6 : below;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - w - 8));
    setPos({ top, left });
  }, [anchor, g, parent]);

  const definition = g?.definition || term.description;
  return (
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className="tterm__peek"
      style={pos ? { top: pos.top, left: pos.left } : { top: anchor.bottom + 6, left: anchor.left, visibility: 'hidden' }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="tterm__peek-head">
        <strong>{term.name}</strong>
        <TermStatus status={g?.status ?? term.status} draft={g?.isDraft} />
      </div>
      {g?.termTypeLabel && <p className="tterm__peek-type">{g.termTypeLabel}</p>}
      {definition ? <p className="tterm__peek-def">{definition}</p> : g !== undefined && <p className="tstats__muted">No definition.</p>}
      <dl className="tterm__peek-facts">
        {parent && (
          <div>
            <dt>Parent</dt>
            <dd>{parent}</dd>
          </div>
        )}
        {g?.assetCount !== undefined && (
          <div>
            <dt>Used on</dt>
            <dd>
              {g.assetCount.toLocaleString()} {g.assetCount === 1 ? 'asset' : 'assets'}
            </dd>
          </div>
        )}
        {term.assignedBy && (
          <div>
            <dt>Assigned</dt>
            <dd>
              by {term.assignedBy}
              {term.assignedAt ? `, ${formatWhen(term.assignedAt)}` : ''}
            </dd>
          </div>
        )}
      </dl>
      {g === undefined && <p className="tstats__muted">Reading the glossary…</p>}
      <p className="tterm__peek-hint">Select the term for all its details.</p>
    </div>
  );
};

// --- The chip ---

interface ChipProps {
  term: TermRef;
  /** Removes the term from its asset; no remove button without it. */
  onRemove?: () => void;
  removeLabel?: string;
  disabled?: boolean;
  as?: 'li' | 'span';
}

/** A term: hover or focus for a short card, select for everything. */
export const TermChip: React.FC<ChipProps> = ({ term, onRemove, removeLabel, disabled, as = 'span' }) => {
  const id = useId();
  const nameRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [details, setDetails] = useState(false);
  const [typeLabel, setTypeLabel] = useState<string | null>(null);
  const showTimer = useRef<number>();
  const hideTimer = useRef<number>();

  // The term's type ("Default Term Type", …) after its name; the glossary keeps it per term type id (cached).
  useEffect(() => {
    if (!term.termTypeId) return;
    let active = true;
    termType(term.termTypeId)
      .then((t) => active && setTypeLabel(t?.label || t?.name || null))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [term.termTypeId]);

  const clear = () => {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(hideTimer.current);
  };
  const show = (now = false) => {
    clear();
    const go = () => nameRef.current && setAnchor(nameRef.current.getBoundingClientRect());
    if (now) go();
    else showTimer.current = window.setTimeout(go, PEEK_DELAY_MS);
  };
  const hideSoon = () => {
    clear();
    hideTimer.current = window.setTimeout(() => setAnchor(null), HIDE_DELAY_MS);
  };
  const hide = () => {
    clear();
    setAnchor(null);
  };

  useEffect(() => clear, []);

  // Escape closes the card; a scroll would leave it behind, so it closes too.
  useEffect(() => {
    if (!anchor) return;
    const close = () => {
      window.clearTimeout(showTimer.current);
      window.clearTimeout(hideTimer.current);
      setAnchor(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const onScroll = () => close();
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [anchor]);

  const Tag = as;
  return (
    <>
      <Tag className="tables-chip tables-chip--term tterm-chip" onMouseEnter={() => show()} onMouseLeave={hideSoon}>
        <button
          ref={nameRef}
          type="button"
          className="tterm__name"
          aria-describedby={anchor ? `${id}-peek` : undefined}
          aria-haspopup="dialog"
          onFocus={() => show(true)}
          onBlur={hide}
          onClick={() => {
            hide();
            setDetails(true);
          }}
        >
          {term.name}
          {typeLabel && <span className="tterm__type"> · {typeLabel}</span>}
        </button>
        {onRemove && (
          <IconButton size="small" aria-label={removeLabel ?? `Remove the term ${term.name}`} disabled={disabled} onClick={onRemove}>
            <CloseIcon />
          </IconButton>
        )}
      </Tag>
      {/* Both live outside the chip so the page's layout and the chip's hover handling leave them alone. */}
      {anchor && createPortal(<TermPeek id={`${id}-peek`} term={term} anchor={anchor} onEnter={clear} onLeave={hideSoon} />, document.body)}
      {details && createPortal(<TermDetails start={term} onClose={() => setDetails(false)} />, document.body)}
    </>
  );
};

// --- The details ---

type Entry = { kind: 'catalog'; ref: TermRef } | { kind: 'glossary'; id: string; name: string };

interface Resolved {
  g: GlossaryTerm | null;
  /** The catalog's own id of the term (for where it is used). */
  catalogId: string | null;
  name: string;
  description?: string;
  status?: string;
}

/** Child terms, read a hundred at a time as the list scrolls; a find box filters by name in the glossary. */
const ChildTerms: React.FC<{
  parentId: string;
  onOpen: (id: string, name: string) => void;
}> = ({ parentId, onOpen }) => {
  const findId = useId();
  const [find, setFind] = useState('');
  const [needle, setNeedle] = useState('');
  const [items, setItems] = useState<GlossaryTerm[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const sentinel = useRef<HTMLLIElement>(null);
  const gen = useRef(0);

  useEffect(() => {
    const t = window.setTimeout(() => setNeedle(find.trim()), 300);
    return () => window.clearTimeout(t);
  }, [find]);

  const load = (start: number, reset: boolean) => {
    const my = ++gen.current;
    setLoading(true);
    termChildren(parentId, start, CHILD_PAGE, needle || undefined)
      .then((r) => {
        if (my !== gen.current) return;
        setItems((x) => (reset ? r.items : [...x, ...r.items]));
        setTotal(r.total);
      })
      .catch((e) => my === gen.current && setError((e as Error).message))
      .finally(() => my === gen.current && setLoading(false));
  };

  useEffect(() => {
    setItems([]);
    setTotal(null);
    setError(null);
    load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parentId, needle]);

  const more = total !== null && items.length < total;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !more || loading) return;
    const obs = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && load(items.length, false), { rootMargin: '200px' });
    obs.observe(el);
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [more, loading, items.length]);

  if (total === 0 && !needle) return null;
  return (
    <section className="tterm__section" aria-labelledby={`${findId}-h`}>
      <div className="tterm__section-head">
        <h4 id={`${findId}-h`}>
          Child terms
          {total !== null && !needle ? ` (${total.toLocaleString()})` : ''}
        </h4>
        <label htmlFor={findId} className="sr-only">
          Find a child term
        </label>
        <input
          id={findId}
          type="search"
          className="sas-input tterm__find"
          placeholder="Find a child term…"
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
        <span className="tstats__muted" role="status" aria-live="polite">
          {needle && total !== null ? `${total.toLocaleString()} found` : ''}
        </span>
      </div>
      {error && <p className="tgov__error">{error}</p>}
      <ul className="tterm__list">
        {items.map((c) => (
          <li key={c.id}>
            <button type="button" className="tterm__item" onClick={() => onOpen(c.id, c.name)}>
              <strong>{c.name}</strong>
              {c.definition && <span className="tterm__item-def">{c.definition}</span>}
            </button>
          </li>
        ))}
        {more && (
          <li ref={sentinel} className="tstats__muted tterm__more">
            Showing more as you scroll…
          </li>
        )}
        {total === 0 && needle && <li className="tstats__muted">No child term matches.</li>}
      </ul>
      {loading && items.length === 0 && <Loading size="small" />}
    </section>
  );
};

/** The tables and columns a term is assigned to, grouped by table. */
const WhereUsed: React.FC<{
  catalogId: string | null;
  count?: number;
  onDone: () => void;
}> = ({ catalogId, count, onDone }) => {
  const openTable = useContext(OpenTableContext);
  const [assets, setAssets] = useState<TermAsset[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!catalogId) return;
    let active = true;
    setAssets(null);
    termAssets(catalogId)
      .then((a) => active && setAssets(a))
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [catalogId]);

  const groups = useMemo(() => {
    const m = new Map<string, { table?: TermAsset['table']; whole: boolean; columns: string[] }>();
    for (const a of assets ?? []) {
      const key = a.table?.id ?? a.id;
      const g = m.get(key) ?? { table: a.table, whole: false, columns: [] };
      if (a.isColumn) g.columns.push(a.name);
      else g.whole = true;
      if (!g.table && !a.isColumn) g.table = { id: a.id, name: a.name };
      m.set(key, g);
    }
    return [...m.values()];
  }, [assets]);

  const open = async (t: NonNullable<TermAsset['table']>) => {
    const r = t.resource;
    if (!r || !openTable) return;
    if (r.provider === 'cas') {
      const ref: TableRef = {
        provider: 'cas',
        server: r.source,
        caslib: r.library,
        name: r.name,
      };
      const e = await casTableEntry(ref.server, ref.caslib, ref.name).catch(() => undefined);
      if (e === null) {
        setNote(`${r.library}.${r.name} is no longer in its caslib.`);
        return;
      }
      openTable(ref, {
        loaded: e?.loaded ?? true,
        sourceTableName: e?.sourceTableName,
        size: e?.size,
        rowCount: e?.rowCount,
      });
    } else {
      const ctx = sessionStatus().context;
      if (!ctx) {
        setNote('Choose a compute context first; compute tables open in it.');
        return;
      }
      openTable(
        {
          provider: 'compute',
          contextId: ctx.id,
          contextName: ctx.name,
          libref: r.library,
          name: r.name,
        },
        { loaded: true },
      );
    }
    onDone();
  };

  if (!catalogId) return null;
  const shown = assets?.length ?? 0;
  return (
    <section className="tterm__section">
      <h4>
        Where it is used
        {count !== undefined ? ` (${count.toLocaleString()})` : ''}
      </h4>
      {error && <p className="tgov__error">{error}</p>}
      {!assets && !error && <Loading size="small" />}
      {assets && assets.length === 0 && <p className="tstats__muted">Not assigned to any table or column.</p>}
      {note && (
        <p className="tview__status" role="status">
          {note}
        </p>
      )}
      {groups.length > 0 && (
        <ul className="tterm__list">
          {groups.map((g, i) => {
            const where = g.table?.resource ? `${g.table.resource.library}.${g.table.resource.name}` : (g.table?.name ?? '');
            return (
              <li key={g.table?.id ?? i} className="tterm__use">
                {g.table?.resource && openTable ? (
                  <button type="button" className="tables-link" onClick={() => void open(g.table!)} title={`Open ${where}`}>
                    {where}
                  </button>
                ) : (
                  <span>{where || 'A table not in the catalog'}</span>
                )}
                {g.table?.resource && (
                  <span className="tables-chip tables-chip--muted">{g.table.resource.provider === 'cas' ? 'CAS' : 'Compute'}</span>
                )}
                <span className="tstats__muted">
                  {g.whole ? 'the table' : ''}
                  {g.whole && g.columns.length ? ' and ' : ''}
                  {g.columns.length ? `${g.columns.length === 1 ? 'column' : 'columns'} ${g.columns.sort().join(', ')}` : ''}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {count !== undefined && shown > 0 && count > shown && <p className="tstats__muted">The first {shown.toLocaleString()} are listed.</p>}
    </section>
  );
};

/** Everything about a term, with its family one click away. */
export const TermDetails: React.FC<{ start: TermRef; onClose: () => void }> = ({ start, onClose }) => {
  const headRef = useRef<HTMLHeadingElement>(null);
  const [stack, setStack] = useState<Entry[]>([{ kind: 'catalog', ref: start }]);
  const entry = stack[stack.length - 1];
  const [res, setRes] = useState<Resolved | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ancestors, setAncestors] = useState<GlossaryTerm[]>([]);
  const [type, setType] = useState<TermType | null>(null);
  const [relations, setRelations] = useState<TermRelation[] | null>(null);

  useEffect(() => {
    let active = true;
    setRes(null);
    setError(null);
    setAncestors([]);
    setType(null);
    setRelations(null);
    (async () => {
      let r: Resolved;
      if (entry.kind === 'catalog') {
        const g = await glossaryTermFor(catalogKey(entry.ref));
        r = {
          g,
          catalogId: entry.ref.termId,
          name: entry.ref.name,
          description: entry.ref.description,
          status: entry.ref.status,
        };
      } else {
        const g = await glossaryTerm(entry.id);
        const c = await catalogTermFor(g).catch(() => null);
        r = { g, catalogId: c?.id ?? null, name: g.name, status: g.status };
      }
      if (!active) return;
      setRes(r);
      const g = r.g;
      if (!g) return;
      termAncestors(g)
        .then((a) => active && setAncestors(a))
        .catch(() => undefined);
      if (g.termTypeId)
        termType(g.termTypeId)
          .then((t) => active && setType(t))
          .catch(() => undefined);
      termRelations(g.id)
        .then((x) => active && setRelations(x))
        .catch(() => active && setRelations([]));
    })().catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [entry]);

  useEffect(() => {
    if (res) headRef.current?.focus();
  }, [res]);

  const go = (id: string, name: string) => setStack((s) => [...s, { kind: 'glossary', id, name }]);
  const back = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));

  const g = res?.g ?? null;
  const labels = new Map((type?.attributes ?? []).map((a) => [a.name, a.label || a.name]));
  const custom = Object.entries(g?.attributes ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    // A custom attribute that only repeats the definition adds nothing.
    .filter(([, v]) => String(v) !== g?.definition)
    .map(([k, v]) => [labels.get(k) ?? k, typeof v === 'object' ? JSON.stringify(v) : String(v)] as const);
  // Without a glossary term the catalog's description is already the lead paragraph.
  const description = g ? (g.description && g.description !== g.name && g.description !== g.definition ? g.description : '') : '';
  const name = res?.name ?? (entry.kind === 'catalog' ? entry.ref.name : entry.name);

  return (
    <Modal
      title="Glossary term"
      onClose={onClose}
      size="large"
      footer={
        <>
          {stack.length > 1 && (
            <Button variant="secondary" onClick={back}>
              Back to{' '}
              {(() => {
                const p = stack[stack.length - 2];
                return p.kind === 'catalog' ? p.ref.name : p.name;
              })()}
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="tterm">
        {ancestors.length > 0 && (
          <nav aria-label="Place in the glossary" className="tterm__path">
            <ol>
              {ancestors.map((a) => (
                <li key={a.id}>
                  <button type="button" className="tables-link" onClick={() => go(a.id, a.name)}>
                    {a.name}
                  </button>
                </li>
              ))}
              <li aria-current="page">{name}</li>
            </ol>
          </nav>
        )}
        <div className="tterm__title">
          <h3 ref={headRef} tabIndex={-1}>
            {name}
          </h3>
          {g?.termTypeLabel && <span className="tables-chip">{g.termTypeLabel}</span>}
          <TermStatus status={g?.status ?? res?.status} draft={g?.isDraft} />
        </div>
        {error && <Alert variant="error">The term could not be read: {error}</Alert>}
        {!res && !error && <Loading size="small" message="Reading the glossary…" />}
        {res && !g && (
          <Alert variant="info">The glossary has no term that matches this catalog entry, so only what the catalog holds is shown.</Alert>
        )}
        {res && (
          <>
            {(g?.definition || (!g && res.description)) && <p className="tterm__def">{g?.definition || res.description}</p>}
            {g && !g.definition && <p className="tstats__muted">No definition.</p>}
            <dl className="tdetails__list tterm__facts">
              {description && (
                <div>
                  <dt>Description</dt>
                  <dd>{description}</dd>
                </div>
              )}
              {g?.termTypeLabel && (
                <div>
                  <dt>Term type</dt>
                  <dd>{g.termTypeLabel}</dd>
                </div>
              )}
              {(g?.status ?? res.status) && (
                <div>
                  <dt>Status</dt>
                  <dd>
                    {g?.status ?? res.status}
                    {g?.isDraft ? ' (draft)' : ''}
                  </dd>
                </div>
              )}
              {custom.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
              {g?.assetCount !== undefined && (
                <div>
                  <dt>Assigned to</dt>
                  <dd>
                    {g.assetCount.toLocaleString()} {g.assetCount === 1 ? 'asset' : 'assets'}
                  </dd>
                </div>
              )}
              {g?.createdBy && (
                <div>
                  <dt>Created</dt>
                  <dd>
                    {formatWhen(g.creationTimeStamp)} by {g.createdBy}
                  </dd>
                </div>
              )}
              {g?.modifiedBy && g.modifiedTimeStamp !== g.creationTimeStamp && (
                <div>
                  <dt>Last changed</dt>
                  <dd>
                    {formatWhen(g.modifiedTimeStamp)} by {g.modifiedBy}
                  </dd>
                </div>
              )}
            </dl>
            {type?.description && (
              <p className="tstats__muted tterm__typenote">
                {type.label ?? type.name}: {type.description}
              </p>
            )}

            {g?.parentId && (
              <section className="tterm__section">
                <h4>Parent term</h4>
                <button type="button" className="tterm__item" onClick={() => go(g.parentId!, ancestors[ancestors.length - 1]?.name ?? '')}>
                  <strong>{ancestors[ancestors.length - 1]?.name ?? 'The parent term'}</strong>
                  {ancestors[ancestors.length - 1]?.definition && (
                    <span className="tterm__item-def">{ancestors[ancestors.length - 1].definition}</span>
                  )}
                </button>
              </section>
            )}
            {g && <ChildTerms key={g.id} parentId={g.id} onOpen={go} />}
            {relations && relations.length > 0 && (
              <section className="tterm__section">
                <h4>Related terms ({relations.length})</h4>
                <ul className="tterm__list">
                  {relations.map((r) => (
                    <li key={`${r.relatedTermId}-${r.typeName}`}>
                      <button type="button" className="tterm__item" onClick={() => go(r.relatedTermId, r.relatedTermName)}>
                        <strong>{r.relatedTermName}</strong>
                        <span className="tterm__item-def">{[r.typeName, directionText(r.direction)].filter(Boolean).join(' · ')}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <WhereUsed catalogId={res.catalogId} count={g?.assetCount} onDone={onClose} />
          </>
        )}
      </div>
    </Modal>
  );
};
