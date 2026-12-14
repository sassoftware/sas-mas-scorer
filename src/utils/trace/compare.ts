// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What sets a group of records apart from the rest of the batch: each input
 * (and each watched variable, at its value on reaching a node) ranked by how
 * differently it is distributed in the group. It describes, it does not
 * explain: the rules say why a record took a path, this says who tends to.
 *
 * Numbers are compared by the largest gap between the two cumulative
 * distributions (the Kolmogorov–Smirnov distance), categories by the
 * total variation distance between their shares. Both run from 0 (alike) to
 * 1 (no overlap), so the two kinds rank together.
 */

import type { TraceAggregate } from './aggregate';
import { isTraceLevelInputName, isTraceVariableName } from './contract';
import type { TraceBatch } from './playerStore';

export interface NumberSummary {
  n: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
}

export interface CompareItem {
  name: string;
  /** An input, or a watched variable's value on reaching the node. */
  source: 'input' | 'watched';
  kind: 'number' | 'category';
  /** 0 = distributed alike, 1 = no overlap. */
  difference: number;
  group: NumberSummary | Array<{ value: string; share: number }>;
  rest: NumberSummary | Array<{ value: string; share: number }>;
  /** Records with a value, in the group and in the rest. */
  groupN: number;
  restN: number;
}

/** Fewer records than this on either side are not compared. */
const MIN_RECORDS = 3;
/** Category values shown; the rest fold into "Other". */
const TOP_VALUES = 5;

const quantile = (sorted: number[], p: number): number => {
  if (sorted.length === 1) return sorted[0];
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (i - lo);
};

export function summarise(values: number[]): NumberSummary {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, min: s[0], q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75), max: s[s.length - 1] };
}

/** Kolmogorov–Smirnov distance between two samples. */
export function ksDistance(a: number[], b: number[]): number {
  const x = [...a].sort((p, q) => p - q);
  const y = [...b].sort((p, q) => p - q);
  let i = 0;
  let j = 0;
  let d = 0;
  while (i < x.length && j < y.length) {
    const v = Math.min(x[i], y[j]);
    while (i < x.length && x[i] <= v) i++;
    while (j < y.length && y[j] <= v) j++;
    d = Math.max(d, Math.abs(i / x.length - j / y.length));
  }
  return d;
}

function shares(values: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  for (const [k, c] of m) m.set(k, c / values.length);
  return m;
}

/** Total variation distance between two share maps. */
export function tvDistance(a: Map<string, number>, b: Map<string, number>): number {
  let s = 0;
  for (const k of new Set([...a.keys(), ...b.keys()])) s += Math.abs((a.get(k) ?? 0) - (b.get(k) ?? 0));
  return s / 2;
}

const asNumber = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return null;
};
const asCategory = (v: unknown): string =>
  v === null || v === undefined || v === '' ? '(missing)' : typeof v === 'object' ? JSON.stringify(v) : String(v);

function compareValues(name: string, source: CompareItem['source'], group: unknown[], rest: unknown[]): CompareItem | null {
  const gPresent = group.filter((v) => v !== null && v !== undefined && v !== '');
  const rPresent = rest.filter((v) => v !== null && v !== undefined && v !== '');
  const numeric = [...gPresent, ...rPresent].length > 0 && [...gPresent, ...rPresent].every((v) => asNumber(v) !== null);
  const distinct = new Set([...gPresent, ...rPresent].map((v) => asCategory(v))).size;
  if (numeric && distinct > TOP_VALUES * 2) {
    const g = gPresent.map((v) => asNumber(v)!);
    const r = rPresent.map((v) => asNumber(v)!);
    if (g.length < MIN_RECORDS || r.length < MIN_RECORDS) return null;
    return { name, source, kind: 'number', difference: ksDistance(g, r), group: summarise(g), rest: summarise(r), groupN: g.length, restN: r.length };
  }
  if (group.length < MIN_RECORDS || rest.length < MIN_RECORDS) return null;
  const gs = shares(group.map(asCategory));
  const rs = shares(rest.map(asCategory));
  if (gs.size + rs.size <= 1) return null;
  // The values that most set the group apart first; the rest folded together.
  const keys = [...new Set([...gs.keys(), ...rs.keys()])].sort(
    (a, b) => Math.abs((gs.get(b) ?? 0) - (rs.get(b) ?? 0)) - Math.abs((gs.get(a) ?? 0) - (rs.get(a) ?? 0)),
  );
  const top = keys.slice(0, TOP_VALUES);
  const fold = (m: Map<string, number>) => {
    const out = top.map((value) => ({ value, share: m.get(value) ?? 0 }));
    const other = keys.slice(TOP_VALUES).reduce((s, k) => s + (m.get(k) ?? 0), 0);
    if (other > 0) out.push({ value: 'Other', share: other });
    return out;
  };
  return { name, source, kind: 'category', difference: tvDistance(gs, rs), group: fold(gs), rest: fold(rs), groupN: group.length, restN: rest.length };
}

/**
 * Rank inputs (and watched variables at `nodeId`) by how differently the
 * group is distributed from the other scored records of the batch.
 */
export function compareWithRest(
  batch: TraceBatch,
  agg: TraceAggregate,
  group: readonly number[],
  nodeId: string | null,
): { items: CompareItem[]; groupN: number; restN: number } {
  const inGroup = new Set(group);
  const scored = batch.records.flatMap((r, i) => (r.outputs ? [i] : []));
  const g = scored.filter((i) => inGroup.has(i));
  const r = scored.filter((i) => !inGroup.has(i));
  const items: CompareItem[] = [];

  // The trace's own inputs (the level) say nothing about the records.
  const inputs = [...new Set(scored.flatMap((i) => Object.keys(batch.records[i].inputs ?? {})))].filter(
    (n) => !isTraceLevelInputName(n) && !isTraceVariableName(n),
  );
  for (const name of inputs) {
    const item = compareValues(name, 'input', g.map((i) => batch.records[i].inputs?.[name]), r.map((i) => batch.records[i].inputs?.[name]));
    if (item) items.push(item);
  }

  // Watched variables as they stood on reaching the node: the last value row before it.
  if (nodeId) {
    const at = (i: number): Map<string, unknown> | null => {
      const visits = agg.visitsOf[i];
      const k = visits?.findIndex((v) => v.nodeId === nodeId) ?? -1;
      if (!visits || k < 0) return null;
      const m = new Map<string, unknown>();
      for (const v of visits.slice(0, k)) for (const row of v.values) m.set(row.id, row.num ?? row.chr);
      return m;
    };
    const gv = g.map(at).filter((m): m is Map<string, unknown> => m !== null);
    const rv = r.map(at).filter((m): m is Map<string, unknown> => m !== null);
    const names = [...new Set([...gv, ...rv].flatMap((m) => [...m.keys()]))];
    for (const name of names) {
      const item = compareValues(name, 'watched', gv.map((m) => m.get(name)), rv.map((m) => m.get(name)));
      if (item) items.push(item);
    }
  }

  items.sort((a, b) => b.difference - a.difference || a.name.localeCompare(b.name));
  return { items, groupN: g.length, restN: r.length };
}
