// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What the Profile and Columns views work out from the catalog's own
 * records, kept in one place so every view says the same thing: how a value
 * reads (dates from SAS formats, percentages, sizes), which record version
 * is which (analysis, reload, edit) and what changed in it, what changed in
 * a column between two analyses, which privacy a column shows, and the
 * governance links with their dates. Nothing here computes a statistic; it
 * only reads and compares what the catalog wrote.
 */

import type { ContactRef, Governance, NoteRef, TermRef } from '../../../api/tables/catalog';
import { reviewLabel } from '../../../api/tables/catalog';
import {
  byPosition, NOT_METRICS, num, privacyLabel, str, type Attrs, type Classification, type ClassificationLink, type ProfileVersion, type RecordVersion,
} from '../../../api/tables/profile';
import type { CatalogProfile } from '../useCatalogProfile';
import { formatBytes, formatStat, formatWhen } from '../format';

// --- Reading values ---

export type DateKind = 'date' | 'datetime' | null;

const SAS_EPOCH = Date.UTC(1960, 0, 1);
const DATETIME_FORMATS = /^(DATETIME|DATEAMPM|E8601DT|B8601DT|IS8601DT|E8601DZ|NLDATM|MDYAMPM|DTDATE|DTWKDATX|DTMONYY|DTYEAR)/;
const DATE_FORMATS = /^(DATE|YYMMDD|MMDDYY|DDMMYY|E8601DA|B8601DA|IS8601DA|WEEKDATE|WORDDATE|MONYY|YYMON|NLDATE|JULIAN|MMYY|YYMM|YYQ|EURDF)/;

/** Whether a numeric column holds SAS dates or datetimes, from its SAS format (nothing else is assumed). */
export function dateKind(a?: Attrs): DateKind {
  if (!a || str(a.dataType) !== 'num') return null;
  const f = str(a.sasFormat || a.sasFormatFull).toUpperCase();
  if (!f) return null;
  if (DATETIME_FORMATS.test(f)) return 'datetime';
  if (DATE_FORMATS.test(f)) return 'date';
  return null;
}

/** A SAS date or datetime value as milliseconds since 1970. */
export const sasToMs = (v: number, kind: 'date' | 'datetime') => SAS_EPOCH + (kind === 'datetime' ? v * 1000 : v * 864e5);

const dateText = (ms: number, withTime: boolean) => {
  const d = new Date(ms);
  return Number.isNaN(d.getTime())
    ? ''
    : withTime
      ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
      : d.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
};

/** 8 Dec 2026 (local date of an ISO time). */
export const shortDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

/** 8 Dec (for chart axes). */
export const axisDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/** Axis labels for analysis times: the date, with the time when two fall on the same day. */
export function axisLabels(isos: string[]): string[] {
  const days = isos.map(axisDate);
  return isos.map((iso, i) =>
    days.filter((d) => d === days[i]).length > 1 ? `${days[i]} ${new Date(iso).toLocaleTimeString(undefined, { timeStyle: 'short' })}` : days[i],
  );
}

/** Byte counts for an axis, precise enough that ticks do not repeat. */
export const bytesTick = (n: number) =>
  n >= 1048576 ? `${+(n / 1048576).toFixed(2)} MB` : n >= 1024 ? `${+(n / 1024).toFixed(1)} KB` : `${Math.round(n)} B`;

/** Attributes whose numbers are dates in a date column. */
const DATE_VALUED = new Set(['min', 'max', 'mean', 'median', 'mode', 'quantiles25', 'quantiles50', 'quantiles75', 'mostCommonValue', 'leastCommonValue']);

export const isPercentKey = (k: string) => /Percent$/.test(k) || /^pctRows/.test(k);

/** A metric value as text: dates in date columns, %, sizes, times, review status and privacy labels. '' when there is none. */
export function valueText(key: string, v: unknown, col?: Attrs): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (key === 'informationPrivacy') return privacyLabel(str(v)) || str(v);
  if (key === 'reviewStatus') return reviewLabel(str(v));
  const n = typeof v === 'number' ? v : null;
  if (n !== null) {
    const dk = dateKind(col);
    if (dk && DATE_VALUED.has(key)) return dateText(sasToMs(n, dk), dk === 'datetime');
    if (key === 'dataSize') return formatBytes(n);
    if (isPercentKey(key)) return `${formatStat(Math.round(n * 10) / 10)}%`;
    return formatStat(n);
  }
  if (Array.isArray(v)) return v.map(String).join(', ');
  const s = str(v);
  if (/^\d{4}-\d\d-\d\dT/.test(s)) return formatWhen(s);
  return s.replace(/^"|"$/g, '').replace(/","/g, ', ');
}

/** The size of a change as text, in the metric's own unit ("10 pts", "121 KB", "3 days"). */
export function deltaText(key: string, d: number, col?: Attrs): string {
  const a = Math.abs(d);
  if (key === 'dataSize') return formatBytes(a);
  if (isPercentKey(key)) return `${formatStat(Math.round(a * 100) / 100)} pts`;
  const dk = dateKind(col);
  if (dk && DATE_VALUED.has(key)) {
    const days = dk === 'datetime' ? a / 86400 : a;
    return `${formatStat(Math.round(days * 10) / 10)} ${days === 1 ? 'day' : 'days'}`;
  }
  return formatStat(Math.round(a * 1e4) / 1e4);
}

/** Two attribute values are the same (numbers within rounding noise). */
export function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  return (a ?? '') === (b ?? '') || JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
}

const plural = (n: number, one: string, many = `${one}s`) => `${formatStat(n)} ${n === 1 ? one : many}`;
export { plural };

// --- Columns ---

export const isNumeric = (a?: Attrs) => str(a?.dataType) === 'num';

/** "Date", "Numeric" or "Character". */
export const typeText = (a?: Attrs) => (dateKind(a) ? 'Date' : isNumeric(a) ? 'Numeric' : 'Character');

/** Metrics measured for numeric columns only, and for character columns only. */
const NUMERIC_ONLY = new Set(['nOutliers', 'skewness', 'kurtosis', 'mean', 'median', 'standardDeviation', 'min', 'max', 'quantiles25', 'quantiles50', 'quantiles75']);
const CHAR_ONLY = new Set(['mismatchedCount', 'blankValueCount', 'charsMinCount', 'charsMaxCount']);

/** Whether a metric is measured for this column's type. */
export const applies = (a: Attrs | undefined, key: string) => (isNumeric(a) ? !CHAR_ONLY.has(key) : !NUMERIC_ONLY.has(key));

/** The catalog's "Most important columns" for the table. */
export const importantColumns = (t: Attrs | undefined): string[] =>
  str(t?.mostImportantFields).split(/[,;]/).map((s) => s.replace(/"/g, '').trim()).filter(Boolean);

/** Missing values, outliers, mismatched values or blanks. */
export const hasIssues = (a?: Attrs) =>
  !!a && ((num(a.missingCount) ?? 0) > 0 || (num(a.nOutliers) ?? 0) > 0 || (num(a.mismatchedCount) ?? 0) > 0 || (num(a.blankValueCount) ?? 0) > 0);

/** The five numbers of a box plot, when the catalog has them all. */
export function boxStats(a?: Attrs) {
  if (!a) return null;
  const min = num(a.min);
  const max = num(a.max);
  const q1 = num(a.quantiles25);
  const median = num(a.median) ?? num(a.quantiles50);
  const q3 = num(a.quantiles75);
  if (min === null || max === null || q1 === null || median === null || q3 === null) return null;
  return { min, q1, median, q3, max, mean: num(a.mean) };
}

/** Column names of an analysis in table order. */
export const namesOf = (a: ProfileVersion | null) => (a ? byPosition([...a.columns.values()]).map((c) => c.name) : []);

export const colOf = (a: ProfileVersion | null | undefined, name: string): Attrs | undefined => a?.columns.get(name.toUpperCase())?.attributes;

/** Attributes not compared between analyses (they describe the record or change every time). */
const SKIP_DIFF = new Set([...NOT_METRICS, 'casDataType', 'sasDataType', 'rawLength', 'bestChartType']);

export interface ColumnChange {
  key: string;
  before: unknown;
  after: unknown;
  /** Size of the change relative to the earlier value (1 for text). */
  rel: number;
}

/** What changed in a column between two analyses, in the catalog's attribute order. */
export function columnChanges(now?: Attrs, then?: Attrs): ColumnChange[] {
  if (!now || !then) return [];
  const keys = new Set([...Object.keys(now), ...Object.keys(then)].filter((k) => !SKIP_DIFF.has(k) && typeof (now[k] ?? then[k]) !== 'object'));
  const out: ColumnChange[] = [];
  for (const k of keys) {
    if (same(now[k], then[k])) continue;
    const a = typeof now[k] === 'number' ? num(now[k]) : null;
    const b = typeof then[k] === 'number' ? num(then[k]) : null;
    out.push({ key: k, before: then[k], after: now[k], rel: a !== null && b !== null ? Math.abs(a - b) / (Math.abs(b) || 1) : 1 });
  }
  return out;
}

/**
 * The classification a column has in use, honestly: the one a user set, else
 * the column's own (semanticTypeId, labelled from the catalog's list of
 * classifications), else none. The best-scoring suggestion is not taken to
 * be in use when the analysis did not assign it.
 */
export function inUseClass(cat: CatalogProfile, name: string, a: Attrs | undefined, choices: Map<string, Classification>): ClassificationLink | undefined {
  const links = cat.classificationLinks(name);
  const user = links.find((l) => l.userAssigned);
  if (user) return user;
  const sid = str(a?.semanticTypeId ?? cat.columns.get(name.toUpperCase())?.instance.attributes?.semanticTypeId);
  if (!sid || sid === 'UNASSIGNED') return undefined;
  const own = links.find((l) => l.id === sid);
  if (own) return own;
  const c = choices.get(sid);
  return c ? { ...c, linkId: '', userAssigned: false, score: num(a?.semanticTypeScore) ?? undefined } : undefined;
}

export type ColumnStatus = 'none' | 'new' | 'gone' | 'changed' | 'same';

/** The privacy a column shows: the user-set classification's when there is one, else the analysis's suggestion. */
export function shownPrivacy(cat: CatalogProfile, name: string, a?: Attrs): string {
  const link = cat.classification(name);
  if (link?.userAssigned) return link.privacy ?? 'none';
  return str(a?.informationPrivacy) || 'none';
}

export const PRIVACY_ORDER = ['private', 'sensitive', 'candidate', 'notSensitive', 'none'];
const privKey = (p: string) => (PRIVACY_ORDER.includes(p) ? p : 'none');

/**
 * The table's privacy. The catalog stores the strongest of its columns' at
 * the analysis; once a user has set a column's classification, it is the
 * strongest of the columns' shown privacy instead, so it follows the change.
 * Older analyses keep what was stored.
 */
export function tablePrivacy(cat: CatalogProfile, a: ProfileVersion): string {
  const stored = str(a.table.informationPrivacy) || 'none';
  if (a !== cat.latest) return stored;
  const cols = [...a.columns.values()];
  if (!cols.some((c) => cat.classificationLinks(c.name).some((l) => l.userAssigned))) return stored;
  const keys = cols.map((c) => privKey(shownPrivacy(cat, c.name, c.attributes)));
  return PRIVACY_ORDER.find((k) => keys.includes(k)) ?? 'none';
}

/** Columns per privacy level in an analysis (shown privacy for the latest, the stored suggestion for older ones). */
export function privacyCounts(cat: CatalogProfile, a: ProfileVersion | null): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(PRIVACY_ORDER.map((k) => [k, 0]));
  if (!a) return out;
  const latest = a === cat.latest;
  for (const c of a.columns.values()) out[privKey(latest ? shownPrivacy(cat, c.name, c.attributes) : str(c.attributes.informationPrivacy) || 'none')] += 1;
  return out;
}

export const privacyGroup = (p: string) => privKey(p);

// --- Record versions ---

export interface VersionRow extends RecordVersion {
  /** 1 for the oldest version kept. */
  no: number;
  /** The latest of its recorded, analysed and modified times. */
  time: string;
  /** "Analysis", "Reload", "Edit" or "First version". */
  what: 'analysis' | 'reload' | 'edit' | 'first';
  changes: string[];
  reviewChanged: boolean;
  descChanged: boolean;
  /** The profile this version carries (null when it has none). */
  analysis: ProfileVersion | null;
}

const latestOf = (...xs: Array<string | undefined>) => xs.filter(Boolean).sort((a, b) => Date.parse(b!) - Date.parse(a!))[0] ?? '';

/** The record versions, newest first, numbered, with what happened in each. */
export function versionRows(versions: RecordVersion[], analyses: ProfileVersion[]): VersionRow[] {
  const n = versions.length;
  return versions.map((v, i) => {
    const p = versions[i + 1];
    const changes: string[] = [];
    let reviewChanged = false;
    let descChanged = false;
    if (p) {
      if (v.rowCount !== p.rowCount) changes.push(`Rows ${formatStat(p.rowCount)} → ${formatStat(v.rowCount)}`);
      if (v.columnCount !== p.columnCount) changes.push(`Columns ${formatStat(p.columnCount)} → ${formatStat(v.columnCount)}`);
      if ((v.reviewStatus ?? 'none') !== (p.reviewStatus ?? 'none')) {
        reviewChanged = true;
        changes.push(`Review status ${reviewLabel(p.reviewStatus ?? 'none')} → ${reviewLabel(v.reviewStatus ?? 'none')}`);
      }
      if ((v.description ?? '') !== (p.description ?? '')) {
        descChanged = true;
        changes.push(!p.description ? 'Description added' : !v.description ? 'Description removed' : 'Description changed');
      }
      if (v.kind === 'reload' && v.rowCount === p.rowCount && v.dateModified) changes.push(`Table modified ${formatWhen(v.dateModified)}`);
    }
    if (!v.analysedAt) changes.push('No profile on this version yet');
    const what = v.kind === 'first' ? (v.analysedAt ? 'analysis' : 'first') : v.kind;
    return {
      ...v, no: n - i, time: latestOf(v.recordedAt, v.analysedAt, v.dateModified), what, changes, reviewChanged, descChanged,
      analysis: analyses.find((a) => a.analysedAt === v.analysedAt) ?? null,
    };
  });
}

/** The version to compare with first: the newest one that carries an earlier analysis, else the one before the current. */
export function defaultCompare(rows: VersionRow[], latest: ProfileVersion | null): VersionRow | null {
  return rows.slice(1).find((v) => v.analysedAt && v.analysedAt !== latest?.analysedAt) ?? rows[1] ?? null;
}

export const versionName = (v: VersionRow, current: VersionRow | null) => `Version ${v.no}${v === current ? ' (current)' : ''}`;

/** Points in time where review status or description changed, for markers on trend charts. */
export function versionMarks(rows: VersionRow[]): Array<{ at: number; tip: string }> {
  return rows
    .filter((v) => v.reviewChanged || v.descChanged)
    .map((v) => ({
      at: Date.parse(v.time),
      tip: `Version ${v.no}, ${formatWhen(v.time)}: ${v.changes.filter((c) => /^Review status|^Description/.test(c)).join('; ')}`,
    }));
}

/** "Changed from Needs review to No status right after the analysis of …", for the latest review status change. */
export function reviewChangeNote(rows: VersionRow[]): string {
  for (let i = 0; i < rows.length - 1; i++) {
    const v = rows[i];
    const p = rows[i + 1];
    if (!v.reviewChanged) continue;
    const when = p.what === 'analysis' && p.analysedAt === v.analysedAt && v.analysedAt
      ? `right after the analysis of ${formatWhen(v.analysedAt)}, so the analysis reset it`
      : `in version ${v.no} (${v.what}, ${formatWhen(v.time)})`;
    return `Changed from ${reviewLabel(p.reviewStatus ?? 'none')} to ${reviewLabel(v.reviewStatus ?? 'none')} ${when}.`;
  }
  return '';
}

// --- Governance links ---

export interface GovItem {
  kind: 'term' | 'note' | 'contact';
  /** The column it is on; undefined for the table. */
  on?: string;
  term?: TermRef;
  note?: NoteRef;
  contact?: ContactRef;
  addedAt?: string;
  addedBy?: string;
}

/** Every term, note and contact on the table and its columns, with when and by whom it was added. */
export function governanceItems(g: Governance | null): GovItem[] {
  if (!g) return [];
  const out: GovItem[] = [];
  for (const t of g.tableTerms) out.push({ kind: 'term', term: t, addedAt: t.assignedAt, addedBy: t.assignedBy });
  for (const c of g.columns) for (const t of c.terms) out.push({ kind: 'term', on: c.instance.name, term: t, addedAt: t.assignedAt, addedBy: t.assignedBy });
  for (const n of g.tableNotes) out.push({ kind: 'note', note: n, addedAt: n.createdAt, addedBy: n.createdBy });
  for (const c of g.columns) for (const n of c.notes) out.push({ kind: 'note', on: c.instance.name, note: n, addedAt: n.createdAt, addedBy: n.createdBy });
  for (const p of g.contacts) out.push({ kind: 'contact', contact: p, addedAt: p.addedAt, addedBy: p.addedBy });
  return out;
}

/** A column's id in the catalog (for its detail records and its SAS Data Governance page). */
export const columnId = (cat: CatalogProfile, name: string) => cat.columns.get(name.toUpperCase())?.instance.id;
