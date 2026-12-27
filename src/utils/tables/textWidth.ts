// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * How wide a piece of text is drawn in the app's own font, for sizing grid
 * columns to their headers. Measured on a canvas; where there is none (tests),
 * an estimate from the character count.
 */

let ctx: CanvasRenderingContext2D | null | undefined;
let base: { family: string; sm: number; xs: number } | null = null;

/** The app's font and its small and extra-small sizes, read once. */
function fonts(): { family: string; sm: number; xs: number } {
  if (base) return base;
  let family = 'sans-serif';
  let sm = 13;
  let xs = 11;
  if (typeof document !== 'undefined' && document.body) {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;font-size:var(--font-size-sm)';
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    sm = parseFloat(cs.fontSize) || sm;
    family = cs.fontFamily || family;
    probe.style.fontSize = 'var(--font-size-xs)';
    xs = parseFloat(getComputedStyle(probe).fontSize) || xs;
    probe.remove();
  }
  base = { family, sm, xs };
  return base;
}

/** Width in CSS pixels of `text` at a size ('sm', 'xs' or pixels) and weight. */
export function textWidth(text: string, size: 'sm' | 'xs' | number, weight = 400): number {
  const f = fonts();
  const px = size === 'sm' ? f.sm : size === 'xs' ? f.xs : size;
  if (ctx === undefined) {
    try {
      ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    } catch {
      ctx = null;
    }
  }
  if (!ctx) return Math.ceil(text.length * px * (weight >= 600 ? 0.62 : 0.56));
  ctx.font = `${weight} ${px}px ${f.family}`;
  return Math.ceil(ctx.measureText(text).width);
}
