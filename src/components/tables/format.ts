// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** 619840 → "605 KB". */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${u === 0 ? v : v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

/** A statistic for reading: up to 6 significant digits, grouped. */
export function formatStat(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  if (Number.isInteger(v)) return v.toLocaleString();
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 1e-4 || abs >= 1e12)) return v.toExponential(4);
  return v.toLocaleString(undefined, { maximumSignificantDigits: 6 });
}

/** 12.345 → "12.3%"; a share of a whole. */
export function formatPct(part: number, whole: number): string {
  if (!whole || !Number.isFinite(part)) return '';
  const p = (part / whole) * 100;
  return `${p === 0 || p >= 10 || p === 100 ? Math.round(p) : p.toFixed(1)}%`;
}

/** ISO time → local date and time, or ''. */
export function formatWhen(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
