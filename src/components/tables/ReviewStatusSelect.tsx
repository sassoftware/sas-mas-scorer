// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A table's review status: a chip with a mark per status (never colour
 * alone), and a compact select after the ARIA listbox pattern: the button
 * shows the current status; Enter, Space or an arrow key opens the list,
 * the arrow keys, Home and End move, Enter or Space picks, Escape closes.
 */

import React, { useEffect, useId, useRef, useState } from 'react';
import { useRefocus } from './focus';
import { reviewLabel, type ReviewStatusOption } from '../../api/tables/catalog';

/** A mark per review status. */
const REVIEW_MARK: Record<string, string> = { none: '○', approved: '✓', review: '?', flagged: '⚑', warning: '!', other: '•' };

export const ReviewChip: React.FC<{ value: string }> = ({ value }) => {
  const v = value || 'none';
  const known = /^[a-z]+$/.test(v) && v in REVIEW_MARK;
  return (
    <span className={`tables-chip tgov__review tgov__review--${known ? v : 'other'}`}>
      <span aria-hidden="true">{REVIEW_MARK[known ? v : 'other']} </span>
      {reviewLabel(v)}
    </span>
  );
};

interface Props {
  value: string;
  /** The statuses the catalog accepts; null while they are read. */
  options: ReviewStatusOption[] | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
}

export const ReviewStatusSelect: React.FC<Props> = ({ value, options, onChange, disabled, label = 'Review status' }) => {
  const id = useId().replace(/:/g, '');
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const list = options && !options.some((o) => o.value === value) ? [...options, { value, label: reviewLabel(value) }] : options ?? [];

  const show = () => {
    if (disabled || list.length === 0) return;
    setActive(Math.max(0, list.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const hide = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const refocus = useRefocus(buttonRef, !!disabled);
  const pick = (v: string) => {
    hide(true);
    if (v === value) return;
    refocus();
    onChange(v);
  };

  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);

  // A click elsewhere closes the list.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onListKey = (e: React.KeyboardEvent<HTMLUListElement>) => {
    const n = list.length;
    switch (e.key) {
      case 'ArrowDown':
        setActive((a) => Math.min(n - 1, a + 1));
        break;
      case 'ArrowUp':
        setActive((a) => Math.max(0, a - 1));
        break;
      case 'Home':
        setActive(0);
        break;
      case 'End':
        setActive(n - 1);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (list[active]) pick(list[active].value);
        return;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        hide(true);
        return;
      case 'Tab':
        hide(false);
        return;
      default: {
        // Type-ahead: the next status starting with the letter.
        if (e.key.length === 1 && /\S/.test(e.key)) {
          const k = e.key.toLowerCase();
          const next = list.findIndex((o, i) => i > active && o.label.toLowerCase().startsWith(k));
          const first = list.findIndex((o) => o.label.toLowerCase().startsWith(k));
          if (next >= 0 || first >= 0) setActive(next >= 0 ? next : first);
        }
        return;
      }
    }
    e.preventDefault();
  };

  return (
    <div className="tgov__rvsel" ref={wrapRef}>
      <span id={`${id}-l`} className="tgov__rvsel-label">{label}</span>
      <button
        ref={buttonRef}
        type="button"
        id={`${id}-b`}
        className="tgov__rvsel-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-labelledby={`${id}-l ${id}-b`}
        disabled={disabled || !options}
        onClick={() => (open ? hide(true) : show())}
        onKeyDown={(e) => {
          if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault();
            show();
          }
        }}
      >
        <ReviewChip value={value} />
        <span className="tgov__rvsel-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul
          ref={listRef}
          id={`${id}-list`}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={`${id}-l`}
          aria-activedescendant={`${id}-o${active}`}
          className="tgov__rvsel-list"
          onKeyDown={onListKey}
          onBlur={(e) => {
            if (!wrapRef.current?.contains(e.relatedTarget as Node)) setOpen(false);
          }}
        >
          {list.map((o, i) => (
            <li
              key={o.value}
              id={`${id}-o${i}`}
              role="option"
              aria-selected={o.value === value}
              className={`tgov__rvsel-opt${i === active ? ' tgov__rvsel-opt--active' : ''}`}
              onMouseMove={() => active !== i && setActive(i)}
              onClick={() => pick(o.value)}
            >
              <ReviewChip value={o.value} />
              {o.description && <span className="tgov__rvsel-desc">{o.description}</span>}
              {o.value === value && <span className="tgov__rvsel-tick" aria-hidden="true">✓</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default ReviewStatusSelect;
