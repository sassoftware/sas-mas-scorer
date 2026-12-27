// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A search box with a list of suggestions, after the ARIA combobox pattern:
 * focus stays in the box, the arrow keys move through the options (the
 * active one is aria-activedescendant), Enter picks, Escape closes the list
 * and then clears the box. The text matches anywhere from the first
 * character; how many match is said and shown.
 */

import React, { useEffect, useId, useRef, useState } from 'react';
import { useRefocus } from './focus';

export interface ComboOption<T> {
  key: string;
  value: T;
  /** The option's accessible name. */
  label: string;
  /** What the option shows (use <Highlight> for the matched text). */
  main: React.ReactNode;
  /** A second, smaller line. */
  sub?: React.ReactNode;
  icon?: React.ReactNode;
  /** An option that makes something new ("Create tag …"); not counted as a match. */
  create?: boolean;
}

export interface ComboResult<T> {
  options: ComboOption<T>[];
  /** Matches in all (the options may be the first of them). */
  total: number;
}

interface Props<T> {
  label: string;
  hideLabel?: boolean;
  placeholder?: string;
  /** "tag" and "tags", for the counts. */
  noun: [string, string];
  search: (text: string) => ComboResult<T> | Promise<ComboResult<T>>;
  onPick: (value: T, option: ComboOption<T>) => void | Promise<unknown>;
  /** Open the list when the box is empty too (on ArrowDown, or on focus). */
  showAllOnFocus?: boolean;
  disabled?: boolean;
  /** More about the active option, beside the list. */
  card?: (value: T) => React.ReactNode;
  /** Said while the box is empty and there is nothing to show yet. */
  prompt?: string;
  className?: string;
}

/** The text with the first match of `q` marked. */
export const Highlight: React.FC<{ text: string; q: string }> = ({ text, q }) => {
  const needle = q.trim().toLowerCase();
  const i = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
};

/** Matches anywhere, those that start with the text first, then by name. */
export function rankMatches<T>(items: T[], text: string, name: (x: T) => string, also?: (x: T) => string): T[] {
  const q = text.trim().toLowerCase();
  if (!q) return [...items].sort((a, b) => name(a).localeCompare(name(b)));
  const hit = (x: T) => name(x).toLowerCase().indexOf(q);
  return items
    .filter((x) => hit(x) >= 0 || (also ? also(x).toLowerCase().includes(q) : false))
    .sort((a, b) => {
      const ha = hit(a);
      const hb = hit(b);
      const ra = ha === 0 ? 0 : ha > 0 ? 1 : 2;
      const rb = hb === 0 ? 0 : hb > 0 ? 1 : 2;
      return ra - rb || name(a).localeCompare(name(b));
    });
}

const SEARCH_DELAY_MS = 150;

export function Combobox<T>({ label, hideLabel, placeholder, noun, search, onPick, showAllOnFocus, disabled, card, prompt, className }: Props<T>) {
  const id = useId().replace(/:/g, '');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<ComboResult<T> | null>(null);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const refocus = useRefocus(inputRef, !!disabled || busy);

  // Searches as the text changes while the list is open; a later answer wins.
  useEffect(() => {
    if (!open) return;
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      Promise.resolve()
        .then(() => search(text))
        .then((r) => {
          if (my !== seq.current) return;
          setResult(r);
          setActive(r.options.length ? 0 : -1);
        })
        .catch((e) => my === seq.current && setError((e as Error).message))
        .finally(() => my === seq.current && setLoading(false));
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [open, text, search]);

  // Keeps the active option in view.
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`${id}-o${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active, id]);

  const close = () => {
    setOpen(false);
    setActive(-1);
  };

  const options = result?.options ?? [];
  const matches = options.filter((o) => !o.create).length;
  const q = text.trim();
  const count = !open
    ? ''
    : error
      ? `The search failed: ${error}`
      : loading && !result
        ? 'Searching…'
        : result && result.total > 0
          ? result.total > matches
            ? `Showing ${matches.toLocaleString()} of ${result.total.toLocaleString()} matches. Type more to narrow.`
            : `${result.total.toLocaleString()} ${result.total === 1 ? 'match' : 'matches'}.`
          : q
            ? `No ${noun[0]} matches “${q}”.${options.some((o) => o.create) ? ' Press Enter to create it.' : ''}`
            : prompt ?? `No ${noun[1]} to choose from.`;

  const pick = async (i: number) => {
    const o = options[i];
    if (!o || busy) return;
    setBusy(true);
    close();
    try {
      await onPick(o.value, o);
      setText('');
      setResult(null);
    } finally {
      refocus();
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const n = options.length;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        if (!open) {
          setOpen(true);
          return;
        }
        if (n) setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % n : (a - 1 + n) % n));
        return;
      case 'Home':
      case 'End':
        if (open && n && e.altKey) {
          e.preventDefault();
          setActive(e.key === 'Home' ? 0 : n - 1);
        }
        return;
      case 'Enter':
        e.preventDefault();
        if (open && active >= 0) void pick(active);
        else if (q) setOpen(true);
        return;
      case 'Escape':
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          close();
        } else if (text) {
          e.preventDefault();
          e.stopPropagation();
          setText('');
        }
        return;
      case 'Tab':
        close();
        return;
      default:
    }
  };

  const activeOption = active >= 0 ? options[active] : undefined;
  const cardBody = card && activeOption && !activeOption.create ? card(activeOption.value) : null;

  return (
    <div className={`tcombo${className ? ` ${className}` : ''}`}>
      <label htmlFor={`${id}-in`} className={hideLabel ? 'sr-only' : 'tcombo__label'}>{label}</label>
      <div className="tcombo__box">
        <span className="tcombo__icon" aria-hidden="true">⌕</span>
        <input
          ref={inputRef}
          id={`${id}-in`}
          className="sas-input tcombo__input"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && active >= 0 ? `${id}-o${active}` : undefined}
          aria-describedby={`${id}-count`}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={text}
          disabled={disabled || busy}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(e.target.value.trim() !== '' || !!showAllOnFocus);
          }}
          onFocus={() => showAllOnFocus && setOpen(true)}
          onBlur={() => close()}
          onKeyDown={onKeyDown}
        />
      </div>
      <span id={`${id}-count`} className="sr-only" aria-live="polite">{count}</span>
      <div className={`tcombo__pop${cardBody ? ' tcombo__pop--card' : ''}`} hidden={!open}>
        <p className="tcombo__count" aria-hidden="true">{count}</p>
        <div className="tcombo__panes">
          <ul ref={listRef} id={`${id}-list`} role="listbox" aria-label={`${label}: suggestions`} className="tcombo__list">
            {options.map((o, i) => (
              <li
                key={o.key}
                id={`${id}-o${i}`}
                role="option"
                aria-selected={i === active}
                aria-label={o.label}
                aria-describedby={i === active && cardBody ? `${id}-card` : undefined}
                className={`tcombo__opt${i === active ? ' tcombo__opt--active' : ''}${o.create ? ' tcombo__opt--create' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => active !== i && setActive(i)}
                onClick={() => void pick(i)}
              >
                <span className="tcombo__main">
                  {o.icon && <span className="tcombo__opt-icon" aria-hidden="true">{o.icon}</span>}
                  <span className="tcombo__text">{o.main}</span>
                </span>
                {o.sub && <span className="tcombo__sub">{o.sub}</span>}
              </li>
            ))}
          </ul>
          {cardBody && (
            <div id={`${id}-card`} className="tcombo__card">
              {cardBody}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default Combobox;
