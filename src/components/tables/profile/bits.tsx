// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Pieces the Profile and Columns views share: a section card with its
 * heading, tools and Copy button; badges for review status, "Important",
 * what changed in compare mode; a change mark against the previous analysis;
 * help buttons that read the catalog's own metric descriptions; a popover
 * that opens on hover or focus and stays open on click (for the lists behind
 * a count); and a column's glossary terms (with their type) and notes.
 * Every state carries an icon or words, never colour alone.
 */

import React, { useEffect, useId, useRef, useState } from 'react';
import type { CatalogColumn, TermRef } from '../../../api/tables/catalog';
import { reviewLabel } from '../../../api/tables/catalog';
import { termType } from '../../../api/tables/glossary';
import { classificationChoices, num, str, type Attrs, type Classification } from '../../../api/tables/profile';
import type { Cell } from '../../../utils/tables/clipboard';
import { ClassificationChip, CopyButton } from '../catalogBits';
import type { CatalogProfile } from '../useCatalogProfile';
import { TermChip } from '../GlossaryTerm';
import { formatWhen } from '../format';
import { deltaText, inUseClass, valueText } from './model';

// --- Icons (decorative; the text next to them carries the meaning) ---

const Svg: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg className="tprof-ico" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    {children}
  </svg>
);
export const FlagIcon = () => (
  <Svg>
    <path d="M3.5 14V2.5M3.5 2.5h8l-1.8 3 1.8 3h-8" />
  </Svg>
);
export const NoteIcon = () => (
  <Svg>
    <path d="M3 2.5h7l3 3V13.5H3z M10 2.5v3h3 M5.5 8.5h5 M5.5 11h3.5" />
  </Svg>
);
export const LockIcon = () => (
  <Svg>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </Svg>
);
export const ShieldIcon = () => (
  <Svg>
    <path d="M8 1.8 13 3.6v4c0 3.1-2.2 5.2-5 6.6-2.8-1.4-5-3.5-5-6.6v-4z" />
  </Svg>
);

// --- Section card ---

/** A titled card with an optional description, tools and a Copy button for its values. */
export const Section: React.FC<{
  id: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  tools?: React.ReactNode;
  copy?: () => { header: string[]; rows: Cell[][] };
  level?: 3 | 4;
  className?: string;
  children: React.ReactNode;
}> = ({ id, title, description, tools, copy, level = 3, className, children }) => {
  const H = level === 3 ? 'h3' : 'h4';
  return (
    <section className={`tprof-card${level === 4 ? ' tprof-card--sub' : ''}${className ? ` ${className}` : ''}`} aria-labelledby={id}>
      <div className="tprof-card__head">
        <div className="tprof-card__titles">
          <H id={id} className="tprof-card__title" tabIndex={-1}>{title}</H>
          {description && <p className="tprof-card__desc">{description}</p>}
        </div>
        {(tools || copy) && (
          <div className="tprof-card__tools">
            {tools}
            {copy && <CopyButton get={copy} />}
          </div>
        )}
      </div>
      {children}
    </section>
  );
};

// --- Help from the catalog definitions ---

/** "?" that shows the catalog's description of a metric on hover or focus. */
export const Help: React.FC<{ text?: string; name: string }> = ({ text, name }) => {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <span className="tprof-help" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="tprof-help__btn"
        aria-label={`What is ${name}?`}
        aria-describedby={`${id}-d`}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        onClick={() => setOpen((o) => !o)}
      >
        ?
      </button>
      <span id={`${id}-d`} role="tooltip" className="tprof-help__tip" hidden={!open}>
        {text}
      </span>
    </span>
  );
};

// --- Badges ---

const REVIEW_ICON: Record<string, string> = { approved: '✓', review: '◷', flagged: '⚑', warning: '⚠', none: '○', other: '•' };

/** A review status with its icon and label. */
export const ReviewBadge: React.FC<{ value?: string }> = ({ value }) => {
  const v = value || 'none';
  return (
    <span className={`tprof-badge tprof-review tprof-review--${v.replace(/[^a-z]/gi, '').toLowerCase()}`}>
      <span aria-hidden="true">{REVIEW_ICON[v] ?? '•'} </span>
      {reviewLabel(v)}
    </span>
  );
};

/** In the catalog's "Most important columns". */
export const ImportantBadge: React.FC = () => (
  <span className="tprof-badge tprof-badge--imp" title="Listed in the catalog's “Most important columns” for this table.">
    <FlagIcon />
    Important
  </span>
);

/** "catalog" or "app history": where an analysis's profile came from. */
export const SourceBadge: React.FC<{ source?: 'catalog' | 'app' }> = ({ source }) =>
  source === 'app' ? (
    <span className="tprof-badge tprof-badge--muted" title="From the profile history this app records (the catalog no longer keeps this version).">app history</span>
  ) : (
    <span className="tprof-badge tprof-badge--cat" title="From SAS Information Catalog's record of the table.">catalog</span>
  );

/** What happened to a column between the compared version and now. */
export const StatusBadge: React.FC<{ status: 'none' | 'new' | 'gone' | 'changed' | 'same'; count?: number }> = ({ status, count }) => {
  if (status === 'new') return <span className="tprof-badge tprof-badge--new"><span aria-hidden="true">＋ </span>New</span>;
  if (status === 'gone') return <span className="tprof-badge tprof-badge--gone"><span aria-hidden="true">✕ </span>Removed</span>;
  if (status === 'changed') return <span className="tprof-badge tprof-badge--chg">{count} changed</span>;
  if (status === 'same') return <span className="tprof-badge tprof-badge--muted">No change</span>;
  return null;
};

/**
 * "▲ 300" next to a value that changed since another analysis, in the
 * metric's own unit (points, bytes, days); nothing when it did not change.
 * The tooltip and screen-reader text say from what to what.
 */
export const Since: React.FC<{ k: string; now: unknown; then: unknown; col?: Attrs; since?: string; better?: 'up' | 'down' }> = ({
  k, now, then, col, since, better,
}) => {
  const a = num(now);
  const b = num(then);
  if (a === null || b === null || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))) return null;
  const up = a > b;
  const good = better ? (better === 'up') === up : null;
  const amount = deltaText(k, a - b, col);
  const what = `${up ? 'up' : 'down'} ${amount} since the analysis${since ? ` of ${since}` : ' before'}: ${valueText(k, b, col)} → ${valueText(k, a, col)}`;
  return (
    <span className={`tcat-change${good === null ? '' : good ? ' tcat-change--good' : ' tcat-change--bad'}`} title={what[0].toUpperCase() + what.slice(1)}>
      <span aria-hidden="true">{up ? '▲' : '▼'} {amount}</span>
      <span className="sr-only">({what})</span>
    </span>
  );
};

/** Before → after mark for compare mode: same look as Since, worded against the compared version. */
export const Delta: React.FC<{ k: string; now: unknown; then: unknown; col?: Attrs; better?: 'up' | 'down' }> = ({ k, now, then, col, better }) => {
  const a = num(now);
  const b = num(then);
  if (a === null || b === null) return null;
  if (Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))) return <span className="tprof-same">no change</span>;
  const up = a > b;
  const good = better ? (better === 'up') === up : null;
  const amount = deltaText(k, a - b, col);
  return (
    <span className={`tcat-change${good === null ? '' : good ? ' tcat-change--good' : ' tcat-change--bad'}`}>
      <span aria-hidden="true">{up ? '▲' : '▼'} </span>
      <span className="sr-only">{up ? 'up' : 'down'} </span>
      {amount}
      {good !== null && <span className="tprof-delta-word"> {good ? 'better' : 'worse'}</span>}
    </span>
  );
};

/** "(was 96%)" for a value that differs in the compared analysis. */
export const Was: React.FC<{ k: string; now: unknown; then: unknown; col?: Attrs }> = ({ k, now, then, col }) => {
  if (then === undefined || then === null || now === then || (typeof now === 'number' && typeof then === 'number' && Math.abs(now - then) < 1e-9)) return null;
  return <span className="tprof-was">was {valueText(k, then, col) || '–'}</span>;
};

// --- Popover ---

/**
 * A button whose list shows on hover or focus (as a tooltip) and stays open
 * when selected (as a non-modal dialog, so its links can be used). Escape or
 * a click elsewhere closes it; focus returns to the button.
 */
export const Popover: React.FC<{
  trigger: React.ReactNode;
  /** Accessible name of the button. */
  label: string;
  title: string;
  className?: string;
  align?: 'left' | 'right';
  children: React.ReactNode;
}> = ({ trigger, label, title, className, align = 'left', children }) => {
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<'closed' | 'peek' | 'pinned'>('closed');

  useEffect(() => {
    if (state !== 'pinned') return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setState('closed');
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [state]);

  return (
    <span
      ref={wrap}
      className="tprof-pop"
      onMouseEnter={() => setState((s) => (s === 'pinned' ? s : 'peek'))}
      onMouseLeave={() => setState((s) => (s === 'pinned' ? s : 'closed'))}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && state !== 'closed') {
          e.stopPropagation();
          setState('closed');
          btn.current?.focus();
        }
      }}
    >
      <button
        ref={btn}
        type="button"
        className={`tprof-pop__trigger${className ? ` ${className}` : ''}`}
        aria-label={label}
        aria-expanded={state === 'pinned'}
        aria-controls={`${id}-p`}
        aria-describedby={state === 'peek' ? `${id}-p` : undefined}
        onFocus={() => setState((s) => (s === 'pinned' ? s : 'peek'))}
        onBlur={(e) => {
          if (!wrap.current?.contains(e.relatedTarget as Node)) setState((s) => (s === 'pinned' ? s : 'closed'));
        }}
        onClick={() => setState((s) => (s === 'pinned' ? 'closed' : 'pinned'))}
      >
        {trigger}
      </button>
      {state !== 'closed' && (
        <span
          id={`${id}-p`}
          className={`tprof-pop__panel tprof-pop__panel--${align}`}
          role={state === 'pinned' ? 'dialog' : 'tooltip'}
          aria-label={title}
        >
          <span className="tprof-pop__title">{title}</span>
          {children}
        </span>
      )}
    </span>
  );
};

// --- Glossary terms and notes ---

/** The label of a term's type (read once per type from the glossary). */
export function useTermTypeLabel(termTypeId?: string): string {
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (!termTypeId) return;
    let active = true;
    termType(termTypeId)
      .then((t) => active && setLabel(t?.label || t?.name || ''))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [termTypeId]);
  return label;
}

/** A term chip (hover card, select for details) with its term type after it. */
export const TermWithType: React.FC<{ term: TermRef }> = ({ term }) => {
  const type = useTermTypeLabel(term.termTypeId);
  return (
    <span className="tprof-term">
      <TermChip term={term} />
      {type && <span className="tprof-term__type">{type}</span>}
    </span>
  );
};

/** One line about a term for lists: type, status, definition, who added it and when. */
export const TermLine: React.FC<{ term: TermRef; on?: React.ReactNode; full?: boolean }> = ({ term, on, full }) => {
  const type = useTermTypeLabel(term.termTypeId);
  return (
    <div className="tprof-item">
      <div className="tprof-item__head">
        <TermChip term={term} />
        {type && <span className="tprof-term__type">{type}</span>}
        {term.status && <span className="tprof-badge tprof-badge--muted">{term.status}</span>}
        {on && <span className="tprof-item__on">on {on}</span>}
      </div>
      {term.description && <p className={`tprof-item__text${full ? '' : ' tprof-item__text--clamp'}`}>{term.description}</p>}
      {(term.assignedAt || term.assignedBy) && (
        <p className="tprof-item__meta">Added {term.assignedAt ? formatWhen(term.assignedAt) : ''}{term.assignedBy ? ` by ${term.assignedBy}` : ''}</p>
      )}
    </div>
  );
};

/** One note for lists: its text, who added it and when. */
export const NoteLine: React.FC<{ text: string; by?: string; at?: string; on?: React.ReactNode }> = ({ text, by, at, on }) => (
  <div className="tprof-item">
    <div className="tprof-item__head">
      <NoteIcon />
      <strong>Note</strong>
      {on && <span className="tprof-item__on">on {on}</span>}
    </div>
    <p className="tprof-item__text">“{text}”</p>
    {(at || by) && <p className="tprof-item__meta">Added {at ? formatWhen(at) : ''}{by ? ` by ${by}` : ''}</p>}
  </div>
);

/** A column's terms (up to `max`, then "+N") and a note marker that lists the notes. */
export const ColumnGov: React.FC<{ col?: CatalogColumn; max?: number }> = ({ col, max = 2 }) => {
  if (!col || (col.terms.length === 0 && col.notes.length === 0)) return null;
  const more = col.terms.slice(max);
  const name = col.instance.name;
  return (
    <span className="tprof-gov">
      {col.terms.slice(0, max).map((t) => (
        <TermWithType key={t.relId} term={t} />
      ))}
      {more.length > 0 && (
        <Popover trigger={`+${more.length}`} label={`${more.length} more terms on ${name}`} title={`Terms on ${name}`} className="tprof-chipbtn">
          {more.map((t) => (
            <TermLine key={t.relId} term={t} />
          ))}
        </Popover>
      )}
      {col.notes.length > 0 && (
        <Popover
          trigger={
            <>
              <NoteIcon />
              {col.notes.length} {col.notes.length === 1 ? 'note' : 'notes'}
            </>
          }
          label={`${col.notes.length} ${col.notes.length === 1 ? 'note' : 'notes'} on ${name}. Show the text`}
          title={`Notes on ${name}`}
          className="tprof-chipbtn"
        >
          {col.notes.map((n) => (
            <NoteLine key={n.relId} text={n.contents} by={n.createdBy} at={n.createdAt} />
          ))}
        </Popover>
      )}
    </span>
  );
};

// --- Classification in use ---

let choiceMap: Promise<Map<string, Classification>> | null = null;

/** Every classification the catalog knows, by id (read once; to label a column's own classification). */
export function useClassChoices(): Map<string, Classification> {
  const [m, setM] = useState<Map<string, Classification>>(new Map());
  useEffect(() => {
    let active = true;
    if (!choiceMap) {
      choiceMap = classificationChoices().then((l) => new Map(l.map((c) => [c.id, c])));
      choiceMap.catch(() => {
        choiceMap = null;
      });
    }
    choiceMap.then((x) => active && setM(x)).catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  return m;
}

/** The classification chip of a column, or "Not classified" (with the suggestions in its tooltip). */
export const ClassChip: React.FC<{ cat: CatalogProfile; name: string; a?: Attrs; choices: Map<string, Classification> }> = ({ cat, name, a, choices }) => {
  const link = inUseClass(cat, name, a, choices);
  if (link) return <ClassificationChip link={link} />;
  const sid = str(a?.semanticTypeId);
  if (sid && sid !== 'UNASSIGNED') return <ClassificationChip fallbackId={sid} />;
  const others = cat.classificationLinks(name);
  return (
    <span
      className="tprof-tag tprof-tag--none"
      title={others.length ? `The analysis did not assign a classification. Suggestions: ${others.map((o) => `${o.label}${o.score !== undefined ? ` (score ${o.score})` : ''}`).join(', ')}` : 'No classification'}
    >
      Not classified
    </span>
  );
};

// --- Long lists in steps ---

/** Cards or rows drawn at first, and added each time the end comes near. */
export const LIST_STEP = 60;

/**
 * How many of a long list to draw: the first `step`, then `step` more each
 * time the marker after them comes within a screen of view. Starts again
 * when `reset` changes (another find, filter or sort). A wide table's 500
 * columns would otherwise be laid out all at once, and every later change
 * (scrolling in, a value list arriving) lays them out again.
 * In a list with its own scrollbar, mark the scroller `data-steps-root`, so
 * that more is drawn before its end is reached (by Tab too).
 */
export function useSteps(total: number, reset: unknown, step = LIST_STEP): [number, React.RefObject<HTMLDivElement>] {
  const [shown, setShown] = useState(step);
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => setShown(step), [reset, step]);
  useEffect(() => {
    const el = marker.current;
    if (!el || shown >= total || typeof IntersectionObserver === 'undefined') return;
    const root = el.closest('[data-steps-root]');
    // In a scroller the marker can also be scrolled out sideways; that does not count.
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setShown((n) => n + step), {
      root, rootMargin: root ? '100% 10000px' : '100% 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [shown, total, step]);
  return [Math.min(shown, total), marker];
}

/** The marker after a list drawn in steps, saying how much is still to come. */
export const MoreMarker = React.forwardRef<HTMLDivElement, { shown: number; total: number; what: string }>(({ shown, total, what }, ref) =>
  shown < total ? (
    <div ref={ref} className="tprof-more" aria-hidden="true">
      Showing {shown.toLocaleString()} of {total.toLocaleString()} {what}; more as you scroll…
    </div>
  ) : null,
);
MoreMarker.displayName = 'MoreMarker';
