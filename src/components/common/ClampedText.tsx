// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useId, useRef, useState } from 'react';

interface ClampedTextProps {
  text: string;
  /** Lines shown before the text is cut (2 or 3). */
  lines?: 2 | 3;
  /** What the text is, for the button's accessible name, e.g. "the description of Motor Claims". */
  label?: string;
  className?: string;
}

/**
 * Text cut to a few lines with Show more / Show less, so all of it can be
 * read: the button appears only when the text is actually cut. Clicks on the
 * button do not reach a clickable row around it.
 */
export const ClampedText: React.FC<ClampedTextProps> = ({ text, lines = 3, label, className }) => {
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);

  useEffect(() => setOpen(false), [text]);
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [text, open, lines]);

  return (
    <span className={`clamped-text${className ? ` ${className}` : ''}`}>
      <span ref={ref} id={id} className={open ? undefined : `clamped-text__body clamped-text__body--${lines}`}>
        {text}
      </span>
      {(clipped || open) && (
        <button
          type="button"
          className="clamped-text__toggle"
          aria-expanded={open}
          aria-controls={id}
          aria-label={label ? `${open ? 'Show less of' : 'Show more of'} ${label}` : undefined}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </span>
  );
};

export default ClampedText;
