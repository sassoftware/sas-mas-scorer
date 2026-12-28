// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Filters for the Data tab, built without writing SAS: "Add filter" picks a
 * column (by name, label or classification), a condition that fits its type
 * and a value, with the catalog's most frequent values and ranges as
 * suggestions when the table has a profile. Each filter shows as a chip in
 * words; the SAS WHERE clause they make is shown read-only underneath, and
 * "Edit as WHERE" lets an expert write it directly (simple clauses come back
 * as chips, anything else as one Custom WHERE filter). The row counts come
 * from the server, never from the page.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '../common';
import type { GridColumn } from '../../utils/tables/where';
import {
  canIgnoreCase, formatDay, hasTime, isIsoValue, isoFromSasDate, isoFromSasDatetime, itemText, itemWhere, kindOf, KIND_LABEL, opsFor, QUICK_RANGES,
  rangeDates, takesNoValue, whereOf, whereToState,
  type FilterDraft, type FilterItem, type FilterOp, type FilterState, type QuickRange, type ValueKind,
} from '../../utils/tables/filterModel';
import { columnDetail, num, str, type ValueCount } from '../../api/tables/profile';
import { copyText } from '../../utils/apiErrors';
import type { CatalogProfile } from './useCatalogProfile';
import { ClassificationChip } from './catalogBits';
import { CloseIcon } from './tableIcons';
import { formatStat } from './format';

// --- Small pieces ---

/** A column's type as an icon with its name for screen readers. */
export const KindIcon: React.FC<{ kind: ValueKind }> = ({ kind }) => (
  <span className="tfilter__kind" title={KIND_LABEL[kind]}>
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      {kind === 'text' && <path d="M3 4h10M8 4v9" />}
      {kind === 'number' && <path d="M5.5 2.5l-1 11M11 2.5l-1 11M2.5 6h11M2 10.5h11" />}
      {(kind === 'date' || kind === 'datetime') && (
        <>
          <rect x="2.5" y="3.5" width="11" height="10" rx="1" />
          <path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" />
        </>
      )}
    </svg>
    <span className="sr-only">{KIND_LABEL[kind]}</span>
  </span>
);

/** Text with every match of `q` (case ignored) marked. */
export function marked(text: string, q: string): React.ReactNode {
  const query = q.trim().toLowerCase();
  if (!query) return text;
  const low = text.toLowerCase();
  const out: React.ReactNode[] = [];
  let i = 0;
  let j = low.indexOf(query);
  while (j >= 0) {
    if (j > i) out.push(text.slice(i, j));
    out.push(<mark key={j}>{text.slice(j, j + query.length)}</mark>);
    i = j + query.length;
    j = low.indexOf(query, i);
  }
  if (i === 0) return text;
  if (i < text.length) out.push(text.slice(i));
  return out;
}

const DEFAULT_OP: Record<ValueKind, FilterOp> = { text: 'is', number: 'eq', date: 'on', datetime: 'on' };

const findColumn = (columns: readonly GridColumn[], name: string) => columns.find((c) => c.name.toUpperCase() === name.toUpperCase());

// --- The editor of one filter ---

interface EditStart {
  step: 'col' | 'cond';
  draft: FilterDraft;
  /** The filter being changed; none for a new one. */
  id?: number;
  /** Element id to return focus to. */
  anchor: string;
}

interface EditorProps {
  idBase: string;
  columns: GridColumn[];
  catalog: CatalogProfile;
  start: EditStart;
  /** The whole WHERE clause with this filter in place, for the live count. */
  previewWhere: (d: FilterDraft) => string;
  countFor: (where: string, signal: AbortSignal) => Promise<number>;
  onApply: (d: FilterDraft) => void;
  onRemove?: () => void;
  onClose: (refocus: boolean) => void;
}

type Read = { draft: FilterDraft; error?: undefined } | { error: string; draft?: undefined };

const FilterEditor: React.FC<EditorProps> = ({ idBase, columns, catalog, start, previewWhere, countFor, onApply, onRemove, onClose }) => {
  const id = `${idBase}-fx`;
  const rootRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(start.step);
  const [column, setColumn] = useState(start.draft.column);
  const col = findColumn(columns, column);
  const kind: ValueKind = col ? kindOf(col) : 'text';
  const [op, setOp] = useState<FilterOp>(start.draft.op === 'custom' ? DEFAULT_OP[kind] : start.draft.op);
  const v0 = start.draft.values;
  const [typed, setTyped] = useState(start.draft.op === 'oneof' ? '' : v0[0] ?? '');
  const [picked, setPicked] = useState<string[]>(start.draft.op === 'oneof' ? v0 : []);
  const [a, setA] = useState(v0[0] ?? '');
  const [b, setB] = useState(v0[1] ?? '');
  const [range, setRange] = useState<QuickRange>(start.draft.range ?? 'last7');
  const [ignoreCase, setIgnoreCase] = useState(!!start.draft.ignoreCase);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const [top, setTop] = useState<ValueCount[] | null>(null);
  const [preview, setPreview] = useState('');

  // Focus the first field of each step.
  useEffect(() => {
    const el = rootRef.current?.querySelector<HTMLElement>(step === 'col' ? `#${id}-col` : `#${id}-op`);
    el?.focus();
  }, [step, id]);

  // Escape closes; a press outside closes without applying.
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || document.getElementById(start.anchor)?.contains(t)) return;
      onClose(false);
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [onClose, start.anchor]);

  // The catalog's most frequent values of a text column.
  const catCol = col ? catalog.columns.get(col.name.toUpperCase()) : undefined;
  const wantTop = step === 'cond' && kind === 'text' && (op === 'is' || op === 'isnot' || op === 'oneof');
  useEffect(() => {
    setTop(null);
    if (!wantTop || !catCol) return;
    let active = true;
    columnDetail(catCol.instance.id, str(catCol.instance.attributes?.analysisTimeStamp))
      .then((d) => active && setTop((d.top[0]?.values ?? []).filter((x) => x.value !== null && String(x.value).trim() !== '')))
      .catch(() => active && setTop([]));
    return () => {
      active = false;
    };
  }, [wantTop, catCol]);

  const read = (): Read => {
    if (!col) return { error: 'Choose a column.' };
    const base = { column: col.name };
    if (takesNoValue(op)) return { draft: { ...base, op, values: [] } };
    const ci = canIgnoreCase(op) && ignoreCase ? { ignoreCase: true } : {};
    if (kind === 'text') {
      if (op === 'oneof') {
        const extra = typed.split(',').map((s) => s.trim()).filter(Boolean);
        const values = [...new Set([...picked, ...extra])];
        return values.length ? { draft: { ...base, op, values } } : { error: 'Choose at least one value, or type one.' };
      }
      if (op === 'is' || op === 'isnot') return typed ? { draft: { ...base, op, values: [typed], ...ci } } : { error: 'Choose a value, or type one.' };
      return typed ? { draft: { ...base, op, values: [typed], ...ci } } : { error: 'Type the text to look for.' };
    }
    if (kind === 'number') {
      const ok = (s: string) => s.trim() !== '' && Number.isFinite(Number(s));
      if (!ok(a)) return { error: op === 'between' ? 'Enter a number in From.' : 'Enter a number.' };
      if (op !== 'between') return { draft: { ...base, op, values: [a.trim()] } };
      if (!ok(b)) return { error: 'Enter a number in To.' };
      if (Number(a) > Number(b)) return { error: 'From must not be larger than To.' };
      return { draft: { ...base, op, values: [a.trim(), b.trim()] } };
    }
    if (op === 'range') return { draft: { ...base, op, range, values: rangeDates(range) } };
    if (!isIsoValue(a)) return { error: op === 'between' ? 'Enter a date in From.' : 'Enter a date.' };
    if (op !== 'between') return { draft: { ...base, op, values: [a] } };
    if (!isIsoValue(b)) return { error: 'Enter a date in To.' };
    if (a > b) return { error: 'From must not be after To.' };
    return { draft: { ...base, op, values: [a, b] } };
  };
  const current = read();
  const whereNow = current.draft ? previewWhere(current.draft) : null;

  // The rows it would leave, counted by the server when typing pauses.
  useEffect(() => {
    if (whereNow === null || step !== 'cond') {
      setPreview('');
      return;
    }
    const ctl = new AbortController();
    const active = () => !ctl.signal.aborted;
    setPreview('Counting…');
    const t = setTimeout(() => {
      countFor(whereNow, ctl.signal)
        .then((n) => active() && setPreview(`${n.toLocaleString()} row${n === 1 ? '' : 's'} would match`))
        .catch(() => active() && setPreview(''));
    }, 400);
    return () => {
      ctl.abort();
      clearTimeout(t);
    };
  }, [whereNow, step, countFor]);

  const apply = (e?: React.FormEvent) => {
    e?.preventDefault();
    const r = read();
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    onApply(r.draft);
  };

  const pickColumn = (c: GridColumn) => {
    const k = kindOf(c);
    setColumn(c.name);
    setOp(DEFAULT_OP[k]);
    setTyped('');
    setPicked([]);
    setA('');
    setB('');
    setError('');
    setStep('cond');
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    }
  };

  const label = (c: GridColumn) => catalog.columnLabel(c.name) ?? (c.label && c.label !== c.name ? c.label : undefined);

  return (
    <div ref={rootRef} className="tfilter__pop" role="dialog" aria-modal="false" aria-labelledby={`${id}-title`} onKeyDown={onKey}>
      <div className="tfilter__pop-head">
        <h3 id={`${id}-title`} className="tfilter__pop-title">
          {step === 'col' ? 'Add a filter' : (
            <>
              {start.id ? 'Change the filter on ' : 'Filter on '}
              {col?.name}
              {col && label(col) && <span className="tfilter__muted"> {label(col)}</span>}
            </>
          )}
        </h3>
        <IconButton aria-label="Close" size="small" onClick={() => onClose(true)}><CloseIcon /></IconButton>
      </div>

      {step === 'col' ? (
        <ColumnPicker idBase={id} columns={columns} catalog={catalog} label={label} onPick={pickColumn} />
      ) : col && (
        <form onSubmit={apply} noValidate>
          {!start.id && (
            <button type="button" className="tables-link tfilter__change" onClick={() => setStep('col')}>
              Change column
            </button>
          )}
          <div className="tfilter__row">
            <label className="tfilter__field">
              <span>Condition</span>
              <select id={`${id}-op`} className="sas-input" value={op} onChange={(e) => {
                setOp(e.target.value as FilterOp);
                setError('');
              }}>
                {opsFor(kind).map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
              </select>
            </label>
            {kind === 'text' && (op === 'contains' || op === 'starts' || op === 'ends') && (
              <label className="tfilter__field tfilter__grow">
                <span>Text</span>
                <input className="sas-input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
              </label>
            )}
            {kind === 'number' && !takesNoValue(op) && (
              <>
                <label className="tfilter__field">
                  <span>{op === 'between' ? 'From' : 'Value'}</span>
                  <input className="sas-input" inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} autoComplete="off" />
                </label>
                {op === 'between' && (
                  <label className="tfilter__field">
                    <span>To</span>
                    <input className="sas-input" inputMode="decimal" value={b} onChange={(e) => setB(e.target.value)} autoComplete="off" />
                  </label>
                )}
              </>
            )}
            {(kind === 'date' || kind === 'datetime') && op === 'range' && (
              <label className="tfilter__field">
                <span>Range</span>
                <select className="sas-input" value={range} onChange={(e) => setRange(e.target.value as QuickRange)}>
                  {QUICK_RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
              </label>
            )}
            {(kind === 'date' || kind === 'datetime') && op !== 'range' && !takesNoValue(op) && (
              <>
                <DateField label={op === 'between' ? 'From' : 'Date'} value={a} onChange={setA} />
                {op === 'between' && <DateField label="To" value={b} onChange={setB} />}
              </>
            )}
          </div>

          {kind === 'text' && (op === 'is' || op === 'isnot' || op === 'oneof') && (
            <ValueChoices
              idBase={id}
              multi={op === 'oneof'}
              top={top}
              hasProfile={!!catCol}
              picked={op === 'oneof' ? picked : [typed]}
              onPick={(vals) => (op === 'oneof' ? setPicked(vals) : setTyped(vals[0] ?? ''))}
              find={find}
              onFind={setFind}
              typed={typed}
              onTyped={setTyped}
            />
          )}
          {kind === 'text' && canIgnoreCase(op) && (
            <label className="tfilter__check">
              <input type="checkbox" checked={ignoreCase} onChange={(e) => setIgnoreCase(e.target.checked)} />
              Ignore case
            </label>
          )}
          {kind === 'text' && !ignoreCase && canIgnoreCase(op) && <p className="tfilter__note">Case matters, as in SAS.</p>}
          {kind === 'datetime' && op !== 'range' && !takesNoValue(op) && !hasTime(a) && <p className="tfilter__note">A date covers the whole day.</p>}
          {op === 'range' && (
            <p className="tfilter__note">
              {(() => {
                const [x, y] = rangeDates(range);
                return `From ${formatDay(x)} to ${formatDay(y)} (today on this computer).`;
              })()}
            </p>
          )}

          <ProfileHint col={col} kind={kind} catalog={catalog} />

          <p className="tfilter__error" role="alert">{error}</p>
          {whereNow && <p className="tfilter__preview-where"><code>{itemWhere(current.draft!, columns)}</code></p>}
          <div className="tfilter__foot">
            <span className="tfilter__preview" aria-live="polite">{preview}</span>
            <span className="tview__spacer" />
            {onRemove && <Button type="button" size="small" variant="tertiary" onClick={onRemove}>Remove</Button>}
            <Button type="button" size="small" variant="tertiary" onClick={() => onClose(true)}>Cancel</Button>
            <Button type="submit" size="small">{start.id ? 'Update filter' : 'Add filter'}</Button>
          </div>
        </form>
      )}
    </div>
  );
};

const DateField: React.FC<{ label: string; value: string; onChange: (v: string) => void }> = ({ label, value, onChange }) => {
  const withTime = hasTime(value);
  return (
    <label className="tfilter__field">
      <span>{label}</span>
      <input
        className="sas-input"
        type={withTime ? 'datetime-local' : 'date'}
        step={withTime ? 1 : undefined}
        value={withTime ? value.slice(0, 19) : value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
};

/** What the catalog's profile says about the column: its range, or how many distinct values; nothing without a profile. */
const ProfileHint: React.FC<{ col: GridColumn; kind: ValueKind; catalog: CatalogProfile }> = ({ col, kind, catalog }) => {
  const at = catalog.latest;
  const x = at?.columns.get(col.name.toUpperCase())?.attributes;
  if (!at || !x) return null;
  const miss = num(x.missingCount);
  const when = `analysis of ${formatDay(at.analysedAt.slice(0, 10))}`;
  const missing = miss !== null ? `, ${formatStat(miss)} missing` : '';
  let text = '';
  const min = num(x.min);
  const max = num(x.max);
  if (kind === 'number' && min !== null && max !== null) {
    const med = num(x.median) ?? num(x.quantiles50);
    text = `${formatStat(min)} to ${formatStat(max)}${med !== null ? `, median ${formatStat(med)}` : ''}${missing}`;
  } else if ((kind === 'date' || kind === 'datetime') && min !== null && max !== null) {
    const f = (n: number) => formatDay(kind === 'date' ? isoFromSasDate(n) : isoFromSasDatetime(Math.round(n)));
    text = `${f(min)} to ${f(max)}${missing}`;
  } else if (num(x.cardinalityCount) !== null) {
    text = `${formatStat(num(x.cardinalityCount))} distinct values${missing}`;
  }
  if (!text) return null;
  return <p className="tfilter__hint">In the catalog profile ({when}): {text}.</p>;
};

/** Values to choose from: the catalog's most frequent values with their row counts, and a box to type others. */
const ValueChoices: React.FC<{
  idBase: string;
  multi: boolean;
  top: ValueCount[] | null;
  hasProfile: boolean;
  picked: string[];
  onPick: (vals: string[]) => void;
  find: string;
  onFind: (s: string) => void;
  typed: string;
  onTyped: (s: string) => void;
}> = ({ idBase, multi, top, hasProfile, picked, onPick, find, onFind, typed, onTyped }) => {
  const options = useMemo(() => {
    const list = (top ?? []).map((t) => ({ v: String(t.value), n: t.count as number | null }));
    for (const p of multi ? picked : []) if (p && !list.some((o) => o.v === p)) list.unshift({ v: p, n: null });
    const q = find.trim().toLowerCase();
    return q ? list.filter((o) => o.v.toLowerCase().includes(q)) : list;
  }, [top, picked, multi, find]);
  const total = top?.length ?? 0;
  return (
    <fieldset className="tfilter__vals">
      <legend>{multi ? 'Values (choose one or more)' : 'Value'}</legend>
      {hasProfile && top === null && <p className="tfilter__note">Reading the most frequent values…</p>}
      {total > 8 && (
        <input
          className="sas-input tfilter__find"
          aria-label="Find a value"
          placeholder="Find a value"
          value={find}
          onChange={(e) => onFind(e.target.value)}
          autoComplete="off"
        />
      )}
      {options.length > 0 && (
        <div className="tfilter__list">
          {options.map((o) => {
            const on = picked.includes(o.v);
            return (
              <label key={o.v} className="tfilter__opt">
                <input
                  type={multi ? 'checkbox' : 'radio'}
                  name={`${idBase}-v`}
                  checked={on}
                  onChange={(e) => onPick(multi ? (e.target.checked ? [...picked, o.v] : picked.filter((p) => p !== o.v)) : [o.v])}
                />
                <span className="tfilter__optv">{o.v}</span>
                {o.n !== null && <span className="tfilter__muted">{o.n.toLocaleString()} rows</span>}
              </label>
            );
          })}
        </div>
      )}
      {total > 0 && <p className="tfilter__note">Most frequent values in the catalog profile, with their row counts.</p>}
      <label className="tfilter__field">
        <span>{total ? 'Or type a value' : 'Value'}{multi ? ' (separate several with commas)' : ''}</span>
        <input className="sas-input" value={typed} onChange={(e) => onTyped(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>
    </fieldset>
  );
};

/** ARIA 1.2 combobox over the columns: the input keeps focus, the active option is aria-activedescendant. */
const ColumnPicker: React.FC<{
  idBase: string;
  columns: GridColumn[];
  catalog: CatalogProfile;
  label: (c: GridColumn) => string | undefined;
  onPick: (c: GridColumn) => void;
}> = ({ idBase, columns, catalog, label, onPick }) => {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    return columns.filter((c) => !s || [c.name, label(c) ?? '', catalog.classification(c.name)?.label ?? ''].some((t) => t.toLowerCase().includes(s)));
  }, [q, columns, label, catalog]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(`#${idBase}-o${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, idBase]);
  const onKey = (e: React.KeyboardEvent) => {
    const last = hits.length - 1;
    if (e.key === 'ArrowDown') setActive((i) => Math.min(last, i + 1));
    else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (e.key === 'Home' && e.ctrlKey) setActive(0);
    else if (e.key === 'End' && e.ctrlKey) setActive(last);
    else if (e.key === 'Enter') {
      if (hits[active]) onPick(hits[active]);
    } else return;
    e.preventDefault();
  };
  return (
    <div className="tfilter__cbx">
      <label className="tfilter__field" htmlFor={`${idBase}-col`}>
        <span>Column</span>
      </label>
      <input
        id={`${idBase}-col`}
        className="sas-input"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={`${idBase}-list`}
        aria-activedescendant={hits[active] ? `${idBase}-o${active}` : undefined}
        aria-describedby={`${idBase}-count`}
        placeholder="Find a column by name, label or classification"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKey}
        autoComplete="off"
        spellCheck={false}
      />
      <p id={`${idBase}-count`} className="tfilter__note" aria-live="polite">
        {hits.length ? `${hits.length.toLocaleString()} column${hits.length === 1 ? '' : 's'}` : `No column matches “${q.trim()}”.`}
      </p>
      <ul ref={listRef} id={`${idBase}-list`} role="listbox" aria-label="Columns" className="tfilter__options">
        {hits.map((c, i) => {
          const l = label(c);
          const cls = catalog.classification(c.name);
          return (
            <li
              key={c.name}
              id={`${idBase}-o${i}`}
              role="option"
              aria-selected={i === active}
              className={`tfilter__option${i === active ? ' tfilter__option--active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(c)}
              onMouseMove={() => setActive(i)}
            >
              <KindIcon kind={kindOf(c)} />
              <span className="tfilter__option-name">{marked(c.name, q)}</span>
              {l && <span className="tfilter__muted tfilter__option-label">{marked(l, q)}</span>}
              {cls && <ClassificationChip link={cls} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

// --- The filter bar ---

interface Props {
  idBase: string;
  columns: GridColumn[];
  state: FilterState;
  /** A new set of filters, with what changed in words (for the status line). */
  onChange: (next: FilterState, said: string) => void;
  catalog: CatalogProfile;
  /** Rows a filter WHERE clause would leave (the search included), counted by the server. */
  countFor: (filterWhere: string, signal: AbortSignal) => Promise<number>;
  /** Opens the editor on a column (a grid menu's "Add a filter on …"); a new `key` each time. */
  editRequest?: { column: string; key: number } | null;
  /** The row search, at the end of the bar. */
  search?: React.ReactNode;
}

export const FilterBuilder: React.FC<Props> = ({ idBase, columns, state, onChange, catalog, countFor, editRequest, search }) => {
  const addId = `${idBase}-fadd`;
  const boxRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [edit, setEdit] = useState<EditStart | null>(null);
  const [expert, setExpert] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const where = useMemo(() => whereOf(state, columns), [state, columns]);
  const nextId = () => state.items.reduce((m, i) => Math.max(m, i.id), 0) + 1;
  const textOf = (it: FilterDraft) => itemText(it, columns);

  useEffect(() => {
    if (!editRequest) return;
    const c = findColumn(columns, editRequest.column);
    if (!c) return;
    setExpert(null);
    setEdit({ step: 'cond', draft: { column: c.name, op: DEFAULT_OP[kindOf(c)], values: [] }, anchor: addId });
  }, [editRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // The editor opens under what opened it, inside the bar's box.
  useLayoutEffect(() => {
    const pop = popRef.current;
    const box = boxRef.current;
    if (!edit || !pop || !box) return;
    const anchor = document.getElementById(edit.anchor);
    const br = box.getBoundingClientRect();
    const ar = (anchor ?? box).getBoundingClientRect();
    const w = pop.offsetWidth || 480;
    pop.style.left = `${Math.max(0, Math.min(br.width - w, ar.left - br.left))}px`;
    pop.style.top = `${ar.bottom - br.top + 6}px`;
  }, [edit]);

  const close = (refocus: boolean) => {
    const a = edit?.anchor;
    setEdit(null);
    if (refocus && a) setTimeout(() => document.getElementById(a)?.focus(), 0);
  };

  const apply = (d: FilterDraft) => {
    if (!edit) return;
    if (edit.id !== undefined) {
      const items = state.items.map((x) => (x.id === edit.id ? { ...d, id: x.id } : x));
      onChange({ ...state, items }, `Filter changed: ${textOf(d)}.`);
      const chip = `${idBase}-fchip-${edit.id}`;
      setEdit(null);
      setTimeout(() => document.getElementById(chip)?.focus(), 0);
    } else {
      const it: FilterItem = { ...d, id: nextId() };
      onChange({ ...state, items: [...state.items, it] }, `Filter added: ${textOf(d)}.`);
      setEdit(null);
      setTimeout(() => document.getElementById(`${idBase}-fchip-${it.id}`)?.focus(), 0);
    }
  };

  const remove = (it: FilterItem) => {
    onChange({ ...state, items: state.items.filter((x) => x.id !== it.id) }, `Filter removed: ${textOf(it)}.`);
    setEdit(null);
    setTimeout(() => document.getElementById(addId)?.focus(), 0);
  };

  const previewWhere = (d: FilterDraft) => {
    const items = edit?.id !== undefined ? state.items.map((x) => (x.id === edit.id ? { ...d, id: x.id } : x)) : [...state.items, { ...d, id: -1 }];
    return whereOf({ ...state, items }, columns);
  };

  const applyExpert = (e: React.FormEvent) => {
    e.preventDefault();
    if (expert === null) return;
    const { state: next, parsed } = whereToState(expert, columns, nextId());
    const n = next.items.length;
    onChange(
      expert.trim() ? next : { mode: 'all', items: [] },
      !expert.trim() ? 'Filters cleared.' : parsed ? `Read the WHERE clause as ${n} filter${n === 1 ? '' : 's'}.` : 'Kept the WHERE clause as one Custom WHERE filter.',
    );
    setExpert(null);
    setTimeout(() => document.getElementById(`${idBase}-fexpert`)?.focus(), 0);
  };

  return (
    <div ref={boxRef} className="tfilter">
      <div className="tfilter__top">
        <div className="tfilter__bar" role="group" aria-labelledby={`${idBase}-flbl`}>
          <span id={`${idBase}-flbl`} className="tfilter__lbl">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M2.5 3h11l-4.2 5v5l-2.6-1.4V8z" /></svg>
            Filters
          </span>
          {state.items.map((it, i) => {
            const text = textOf(it);
            return (
              <React.Fragment key={it.id}>
                {i > 0 && <span className="tfilter__join">{state.mode === 'any' ? 'or' : 'and'}</span>}
                <span className={`tfilter__chip${it.op === 'custom' ? ' tfilter__chip--custom' : ''}`}>
                  <button
                    type="button"
                    id={`${idBase}-fchip-${it.id}`}
                    className="tfilter__chip-main"
                    aria-label={`Filter: ${text}. Select to change it`}
                    aria-haspopup="dialog"
                    title={itemWhere(it, columns)}
                    onClick={() => {
                      if (it.op === 'custom') {
                        setEdit(null);
                        setExpert(where);
                        return;
                      }
                      setExpert(null);
                      setEdit({ step: 'cond', draft: it, id: it.id, anchor: `${idBase}-fchip-${it.id}` });
                    }}
                  >
                    {text}
                  </button>
                  <button type="button" className="tfilter__chip-x" aria-label={`Remove the filter ${text}`} onClick={() => remove(it)}>
                    <span aria-hidden="true">×</span>
                  </button>
                </span>
              </React.Fragment>
            );
          })}
          <button
            type="button"
            id={addId}
            className="sas-button sas-button--secondary sas-button--small tfilter__add"
            aria-haspopup="dialog"
            aria-expanded={!!edit && edit.id === undefined}
            onClick={() => {
              setExpert(null);
              setEdit(edit && edit.id === undefined ? null : { step: 'col', draft: { column: '', op: 'is', values: [] }, anchor: addId });
            }}
          >
            <span aria-hidden="true">+ </span>Add filter
          </button>
          {state.items.length > 1 && (
            <span className="tfilter__seg" role="group" aria-label="Rows must match">
              {(['all', 'any'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={state.mode === m}
                  className={state.mode === m ? 'tfilter__seg--on' : ''}
                  onClick={() => state.mode !== m && onChange({ ...state, mode: m }, m === 'all' ? 'Rows must match every filter.' : 'Rows must match at least one filter.')}
                >
                  Match {m}
                </button>
              ))}
            </span>
          )}
          {state.items.length > 0 && (
            <Button type="button" size="small" variant="tertiary" onClick={() => {
              onChange({ mode: 'all', items: [] }, 'Filters cleared.');
              setTimeout(() => document.getElementById(addId)?.focus(), 0);
            }}>
              Clear all
            </Button>
          )}
        </div>
        {search}
      </div>

      {expert !== null ? (
        <form className="tfilter__where tfilter__where--edit" onSubmit={applyExpert}>
          <label htmlFor={`${idBase}-fwhere`} className="tfilter__where-lbl">WHERE</label>
          <input
            id={`${idBase}-fwhere`}
            className="sas-input tfilter__where-input"
            value={expert}
            onChange={(e) => setExpert(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setExpert(null);
              }
            }}
            spellCheck={false}
            autoFocus
            aria-describedby={`${idBase}-fwhere-note`}
            placeholder="e.g. COUNTRY in ('Germany', 'France') and AGE >= 30"
          />
          <Button type="submit" size="small">Apply</Button>
          <Button type="button" size="small" variant="tertiary" onClick={() => setExpert(null)}>Cancel</Button>
          <p id={`${idBase}-fwhere-note`} className="tfilter__note tfilter__where-note">
            A SAS WHERE expression. Simple conditions joined by AND or by OR become filters you can click; anything else stays as one Custom
            WHERE filter.
          </p>
        </form>
      ) : (
        <div className="tfilter__where">
          <span className="tfilter__where-lbl" aria-hidden={!where}>WHERE</span>
          {where ? (
            <>
              <code className="tfilter__code" tabIndex={0} aria-label="The filters as a SAS WHERE clause">{where}</code>
              <button
                type="button"
                className="tables-link"
                onClick={() => void copyText(where).then((ok) => {
                  setCopied(ok ? 'Copied.' : 'Could not copy.');
                  setTimeout(() => setCopied(''), 2000);
                })}
              >
                Copy
              </button>
            </>
          ) : (
            <span className="tfilter__muted">No filter: every row is shown.</span>
          )}
          <button type="button" id={`${idBase}-fexpert`} className="tables-link" onClick={() => {
            setEdit(null);
            setExpert(where);
          }}>
            Edit as WHERE
          </button>
          <span className="tfilter__muted" role="status" aria-live="polite">{copied}</span>
        </div>
      )}

      {edit && (
        <div ref={popRef} className="tfilter__popwrap">
          <FilterEditor
            key={`${edit.id ?? 'new'}-${edit.anchor}-${edit.draft.column}`}
            idBase={idBase}
            columns={columns}
            catalog={catalog}
            start={edit}
            previewWhere={previewWhere}
            countFor={countFor}
            onApply={apply}
            onRemove={edit.id !== undefined ? () => remove(state.items.find((x) => x.id === edit.id)!) : undefined}
            onClose={close}
          />
        </div>
      )}
    </div>
  );
};

export default FilterBuilder;
