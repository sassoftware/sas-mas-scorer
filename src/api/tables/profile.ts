// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The profile SAS Information Catalog keeps for a table: the metrics its
 * analysis writes on the table and each column, the detail records behind
 * them (top and bottom values, character patterns, correlations), and the
 * profiles of earlier analyses.
 *
 * Catalog facts this relies on (read live, 2026-12-08):
 * - every profile metric is an attribute of the table or column instance;
 *   their labels and descriptions are in the catalog definitions (dataSet,
 *   sasTable, casTable; dataField, sasColumn, casColumn), so new metrics show
 *   up labelled without a code change;
 * - top values, bottom values and character patterns are their own instances
 *   (valueCountCollection, fieldPatternCollection), linked to the column by
 *   topNCollectionsForDataField, bottomNCollectionsForDataField and
 *   fieldPatternCollectionsForDataField; correlations are correlationCollection
 *   instances linked to the table by dataFieldCorrelationsForDataset. Each
 *   carries the analysisTimeStamp of the analysis that wrote it, and older
 *   ones are often kept, so they can show how top values moved;
 * - /catalog/instances/{table}/history lists the last versions of the
 *   table's record (at most ten were seen; a reload makes a version too), and
 *   /history/{id} returns that version as an archive with the table and every
 *   column as they were, metrics included. Columns have no useful history of
 *   their own.
 */

import { sasViyaClient } from '../client';
import { fetchAllPaginated } from '../paginate';
import { registerViewCache } from '../../utils/viewCaches';
import type { CatalogInstance } from './catalog';
import { inChunks } from '../../utils/tables/chunks';

const REL_TYPE = 'application/vnd.sas.metadata.instance.relationship+json';
const ARCHIVE_TYPE = 'application/vnd.sas.metadata.instance.archive+json';
const q = (v: string) => `'${v.replace(/'/g, "\\'")}'`;

export type Attrs = Record<string, unknown>;

// --- Labels for the metrics ---

export interface MetricLabel {
  label: string;
  description?: string;
}

const DEFINITION_NAMES = ['dataSet', 'sasTable', 'casTable', 'dataField', 'sasColumn', 'casColumn'];
let labels: Promise<Map<string, MetricLabel>> | null = null;

/** Label and description of every attribute the table and column definitions declare. */
export function metricLabels(): Promise<Map<string, MetricLabel>> {
  if (!labels) {
    labels = (async () => {
      const r = await sasViyaClient.get('/catalog/definitions', {
        params: { filter: `in(name,${DEFINITION_NAMES.map(q).join(',')})`, limit: 50 },
        headers: { Accept: 'application/json' },
      });
      const ids = ((r.data?.items ?? []) as Array<{ id: string }>).map((d) => d.id);
      const out = new Map<string, MetricLabel>();
      const defs = await Promise.all(
        ids.map((id) =>
          sasViyaClient
            .get(`/catalog/definitions/${encodeURIComponent(id)}`, { headers: { Accept: 'application/vnd.sas.metadata.definition.entity+json' } })
            .then((x) => x.data as { attributeDefinitions?: Record<string, { label?: string; description?: string }> })
            .catch(() => null),
        ),
      );
      for (const d of defs) {
        for (const [name, a] of Object.entries(d?.attributeDefinitions ?? {})) {
          if (!out.has(name) && a.label) out.set(name, { label: a.label, description: a.description });
        }
      }
      return out;
    })();
    labels.catch(() => {
      labels = null;
    });
  }
  return labels;
}

/** "nOutliers" → "N outliers", for an attribute no definition labels. */
export const humanize = (name: string) =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/\b([A-Z])([a-z])/g, (m, a, b, i) => (i ? a.toLowerCase() + b : m));

// --- Reading values ---

export const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
export const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** Columns ordered as in the table. */
export function byPosition<T extends { attributes?: Attrs; name: string }>(cols: T[]): T[] {
  return [...cols].sort((x, y) => (num(x.attributes?.ordinalPosition) ?? 1e9) - (num(y.attributes?.ordinalPosition) ?? 1e9) || x.name.localeCompare(y.name));
}

// --- Detail records ---

export interface ValueCount {
  value: string | number | null;
  count: number;
  rank?: number;
}

export interface ColumnDetail {
  /** Per analysis time, newest first. */
  top: Array<{ at: string; values: ValueCount[] }>;
  bottom: Array<{ at: string; values: ValueCount[] }>;
  patterns: Array<{ at: string; values: Array<{ pattern: string; count: number }> }>;
  /** Keywords mined from a text column (newest record). */
  keywords: Array<{ term: string; count: number; pct: number }>;
  /** Languages found in a text column (newest record). */
  languages: LanguageShare[];
}

interface Collection {
  id: string;
  type: string;
  attributes?: { analysisTimeStamp?: string; values?: Array<Record<string, unknown>> };
}

/** Every relationship that matches the filter, `limit` a page. */
function relationshipsOf(filter: string, limit = 1000): Promise<Array<{ definition?: string; endpoint1Id: string; endpoint2Id: string }>> {
  return fetchAllPaginated('/catalog/instances', {
    params: { filter },
    headers: { Accept: 'application/vnd.sas.collection+json', 'Accept-Item': REL_TYPE },
    pageSize: limit,
    maxPages: 100,
  });
}

/** The instances with these ids; `and` narrows them further (another filter). */
function collections(ids: string[], and?: string): Promise<Collection[]> {
  return inChunks(ids, 100, async (chunk) => {
    const byId = `in(id,${chunk.map(q).join(',')})`;
    const r = await sasViyaClient.get('/catalog/instances', {
      params: { filter: and ? `and(${byId},${and})` : byId, limit: chunk.length },
      headers: { Accept: 'application/json' },
    });
    return (r.data?.items ?? []) as Collection[];
  });
}

const newestFirst = <T extends { at: string }>(xs: T[]) => xs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

const details = new Map<string, Promise<ColumnDetail>>();
const tops = new Map<string, Promise<TopValues | null>>();
const correlationCache = new Map<string, Promise<Correlation[]>>();
const historyCache = new Map<string, Promise<ProfileVersion[]>>();
const archiveCache = new Map<string, Promise<ProfileVersion | null>>();
/** History archives kept (by link); the oldest read goes first. */
const ARCHIVES_KEPT = 100;
registerViewCache('tablesCatalogProfile', () => {
  details.clear();
  tops.clear();
  correlationCache.clear();
  historyCache.clear();
  archiveCache.clear();
});

/**
 * Top values, bottom values and patterns of a column, for every analysis the
 * catalog kept them; `latest` (the column's analysis time) keys the cache, so
 * a new analysis is read afresh.
 */
export function columnDetail(columnId: string, latest = ''): Promise<ColumnDetail> {
  const key = `${columnId}|${latest}`;
  let p = details.get(key);
  if (!p) {
    p = (async () => {
      const rels = await relationshipsOf(
        `and(in(definition,'topNCollectionsForDataField','bottomNCollectionsForDataField','fieldPatternCollectionsForDataField','keywordCollectionsForDataField','languageIDCollectionsForDataField'),eq(endpoint1Id,${q(columnId)}))`,
      );
      const kind = new Map(rels.map((r) => [r.endpoint2Id, r.definition ?? '']));
      const cols = await collections([...kind.keys()]);
      const d: ColumnDetail = { top: [], bottom: [], patterns: [], keywords: [], languages: [] };
      const newest = (k: string) => newestFirst(cols.filter((c) => kind.get(c.id) === k).map((c) => ({ at: c.attributes?.analysisTimeStamp ?? '', c })))[0]?.c;
      d.languages = languagesOf(newest('languageIDCollectionsForDataField'));
      d.keywords = (newest('keywordCollectionsForDataField')?.attributes?.values ?? [])
        .map((v) => ({ term: str(v.term), count: num(v.termFrequency) ?? 0, pct: num(v.termFrequencyPct) ?? 0 }))
        .filter((k) => k.term)
        .sort((a, b) => b.count - a.count);
      for (const c of cols) {
        const at = c.attributes?.analysisTimeStamp ?? '';
        const vals = c.attributes?.values ?? [];
        const k = kind.get(c.id);
        if (k === 'keywordCollectionsForDataField' || k === 'languageIDCollectionsForDataField') continue;
        if (k === 'fieldPatternCollectionsForDataField') {
          d.patterns.push({ at, values: vals.map((v) => ({ pattern: str(v.pattern_char), count: num(v.pattern_count) ?? 0 })).sort((a, b) => b.count - a.count) });
        } else {
          const values = vals
            .map((v) => ({ value: (v.characterValue ?? v.numericValue ?? null) as string | number | null, count: num(v.count) ?? 0, rank: num(v.rank) ?? undefined }))
            .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
          (k === 'topNCollectionsForDataField' ? d.top : d.bottom).push({ at, values });
        }
      }
      newestFirst(d.top);
      newestFirst(d.bottom);
      newestFirst(d.patterns);
      return d;
    })();
    details.set(key, p);
    p.catch(() => details.delete(key));
  }
  return p;
}

// --- Top values for many columns at once ---

export interface TopValues {
  at: string;
  values: ValueCount[];
}

const valuesOf = (c: Collection | undefined): ValueCount[] =>
  (c?.attributes?.values ?? [])
    .map((v) => ({ value: (v.characterValue ?? v.numericValue ?? null) as string | number | null, count: num(v.count) ?? 0, rank: num(v.rank) ?? undefined }))
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));

/** Columns asked for since the last read, by analysis time; read together a moment later. */
const topWanted = new Map<string, Map<string, { resolve: (t: TopValues | null) => void; reject: (e: unknown) => void }>>();
let topTimer: ReturnType<typeof setTimeout> | null = null;
/** Wait this long for more cards to ask, so one read serves them all. */
const TOP_GATHER_MS = 30;
const TOP_BATCH = 100;

async function readTops(latest: string, ids: string[]): Promise<Map<string, TopValues>> {
  const rels = await relationshipsOf(`and(eq(definition,'topNCollectionsForDataField'),in(endpoint1Id,${ids.map(q).join(',')}))`);
  const colOf = new Map(rels.map((r) => [r.endpoint2Id, r.endpoint1Id]));
  const all = [...colOf.keys()];
  // The latest analysis's lists only; the columns it has none for take their newest.
  let found = latest ? await collections(all, `eq(attributes.analysisTimeStamp,${q(latest)})`).catch(() => []) : [];
  const have = new Set(found.map((c) => colOf.get(c.id)));
  const rest = all.filter((id) => !have.has(colOf.get(id)));
  if (rest.length) found = found.concat(await collections(rest));
  const out = new Map<string, TopValues>();
  for (const { c } of newestFirst(found.map((c) => ({ at: c.attributes?.analysisTimeStamp ?? '', c })))) {
    const col = colOf.get(c.id);
    if (col && !out.has(col)) out.set(col, { at: c.attributes?.analysisTimeStamp ?? '', values: valuesOf(c) });
  }
  return out;
}

function flushTops(): void {
  topTimer = null;
  for (const [latest, want] of topWanted) {
    topWanted.delete(latest);
    const ids = [...want.keys()];
    for (let i = 0; i < ids.length; i += TOP_BATCH) {
      const part = ids.slice(i, i + TOP_BATCH);
      readTops(latest, part).then(
        (got) => part.forEach((id) => want.get(id)!.resolve(got.get(id) ?? null)),
        (e) => part.forEach((id) => want.get(id)!.reject(e)),
      );
    }
  }
}

/**
 * A column's most frequent values in its latest analysis (null when none is
 * recorded). The cards on screen ask at about the same time, so their
 * columns are read together: two requests for a hundred columns instead of
 * two for each. A column whose full detail was read already takes it from there.
 */
export function topValues(columnId: string, latest = ''): Promise<TopValues | null> {
  const key = `${columnId}|${latest}`;
  let p = tops.get(key);
  if (!p) {
    const full = details.get(key);
    p = full
      ? full.then((d) => d.top[0] ?? null)
      : new Promise<TopValues | null>((resolve, reject) => {
          let want = topWanted.get(latest);
          if (!want) topWanted.set(latest, (want = new Map()));
          want.set(columnId, { resolve, reject });
          if (!topTimer) topTimer = setTimeout(flushTops, TOP_GATHER_MS);
        });
    tops.set(key, p);
    p.catch(() => tops.delete(key));
  }
  return p;
}

export interface Correlation {
  a: string;
  b: string;
  score: number;
  /** Pearson for two interval columns, NormMI (normalised mutual information) otherwise. */
  stat: string;
  kind?: string;
}

/** The correlations the latest analysis found between the table's columns. */
export function correlations(tableId: string, analysedAt: string): Promise<Correlation[]> {
  const key = `${tableId}|${analysedAt}`;
  let p = correlationCache.get(key);
  if (!p) {
    p = (async () => {
      const rels = await relationshipsOf(`and(eq(definition,'dataFieldCorrelationsForDataset'),eq(endpoint1Id,${q(tableId)}))`);
      const ids = rels.map((r) => r.endpoint2Id);
      // Older analyses' correlations stay linked too; ask for this analysis's only, else take the newest.
      let found = analysedAt ? await collections(ids, `eq(attributes.analysisTimeStamp,${q(analysedAt)})`).catch(() => []) : [];
      if (found.length === 0) found = await collections(ids);
      const pick = newestFirst(found.map((c) => ({ at: c.attributes?.analysisTimeStamp ?? '', c })))[0]?.c;
      return (pick?.attributes?.values ?? [])
        .map((v) => ({ a: str(v.dataField), b: str(v.correlatedDataField), score: num(v.correlationScore) ?? 0, stat: str(v.correlationStat), kind: str(v.correlationType) || undefined }))
        .filter((c) => c.a && c.b);
    })();
    correlationCache.set(key, p);
    p.catch(() => correlationCache.delete(key));
  }
  return p;
}

// --- Versions of the record, and earlier analyses ---

/** A version of the table's catalog record (written by an analysis, a reload or an edit). */
export interface RecordVersion {
  /** The history entry's id (the archive's). */
  id: string;
  recordedAt: string;
  recordedBy?: string;
  analysedAt?: string;
  rowCount: number | null;
  columnCount: number | null;
  dataSize: number | null;
  reviewStatus?: string;
  description?: string;
  dateModified?: string;
  /** What made this version, inferred from what changed against the version before it. */
  kind: 'first' | 'analysis' | 'reload' | 'edit';
  archiveHref?: string;
}

export interface ProfileVersion {
  /** When the analysis ran (the profile's time). */
  analysedAt: string;
  runId?: string;
  /** When this version of the record was written. */
  recordedAt: string;
  table: Attrs;
  description?: string;
  /** Column attributes (and SAS label) by upper-case column name. */
  columns: Map<string, { name: string; label?: string; attributes: Attrs }>;
  /** Where it came from. */
  source: 'catalog' | 'app';
}

interface HistoryItem {
  modifiedTimeStamp?: string;
  modifiedBy?: string;
  description?: string;
  attributes?: Attrs;
  links?: Array<{ rel: string; href: string }>;
}

const versionCache = new Map<string, Promise<RecordVersion[]>>();
registerViewCache('tablesCatalogVersions', () => versionCache.clear());

/**
 * Every version of the table's record the catalog kept (the last ten or so),
 * newest first, with the table's shape, review status and description as they
 * were. `latest` (the current analysis time) keys the cache.
 */
export function recordVersions(tableId: string, latest = ''): Promise<RecordVersion[]> {
  const key = `${tableId}|${latest}`;
  let p = versionCache.get(key);
  if (!p) {
    p = (async () => {
      const r = await sasViyaClient.get(`/catalog/instances/${encodeURIComponent(tableId)}/history`, {
        params: { limit: 100 },
        headers: { Accept: 'application/json' },
      });
      const items = (r.data?.items ?? []) as HistoryItem[];
      const out: RecordVersion[] = items.map((it, i) => {
        const a = it.attributes ?? {};
        const href = it.links?.find((l) => l.rel === 'historyArchive')?.href;
        return {
          id: href?.split('/').pop() ?? String(i),
          recordedAt: str(it.modifiedTimeStamp),
          recordedBy: it.modifiedBy || undefined,
          analysedAt: str(a.analysisTimeStamp) || undefined,
          rowCount: num(a.rowCount),
          columnCount: num(a.columnCount),
          dataSize: num(a.dataSize),
          reviewStatus: str(a.reviewStatus) || undefined,
          description: it.description || undefined,
          dateModified: str(a.dateModified) || undefined,
          kind: 'edit',
          archiveHref: href,
        };
      });
      // Oldest first: a new analysis time is an analysis, a new data time or shape a reload, anything else an edit.
      for (let i = out.length - 1; i >= 0; i--) {
        const v = out[i];
        const before = out[i + 1];
        if (!before) v.kind = 'first';
        else if (v.analysedAt && v.analysedAt !== before.analysedAt) v.kind = 'analysis';
        else if (v.dateModified !== before.dateModified || v.rowCount !== before.rowCount || v.columnCount !== before.columnCount) v.kind = 'reload';
        else v.kind = 'edit';
      }
      return out;
    })();
    versionCache.set(key, p);
    p.catch(() => versionCache.delete(key));
  }
  return p;
}

/**
 * One profile per analysis the catalog still has a version of, newest first.
 * Versions that share an analysis time (a reload, an edit) carry the same
 * profile, so one archive per analysis is read.
 */
export function profileVersions(tableId: string, latest = ''): Promise<ProfileVersion[]> {
  const key = `${tableId}|${latest}`;
  let p = historyCache.get(key);
  if (!p) {
    p = (async () => {
      const versions = await recordVersions(tableId, latest).catch(() => [] as RecordVersion[]);
      const seen = new Set<string>();
      const picks = versions.filter((v) => {
        if (!v.analysedAt || seen.has(v.analysedAt) || !v.archiveHref) return false;
        seen.add(v.analysedAt);
        return true;
      });
      const out = await Promise.all(picks.map((v) => archiveProfile(tableId, v)));
      return out.filter((v): v is ProfileVersion => !!v).sort((x, y) => Date.parse(y.analysedAt) - Date.parse(x.analysedAt));
    })();
    historyCache.set(key, p);
    p.catch(() => historyCache.delete(key));
  }
  return p;
}

/**
 * The profile in one version's archive. An archive never changes, so it is
 * read once: after an edit only the new version's archive is read, not one
 * per analysis again (each holds every column and can be megabytes).
 */
function archiveProfile(tableId: string, v: RecordVersion): Promise<ProfileVersion | null> {
  const href = v.archiveHref!;
  let p = archiveCache.get(href);
  if (!p) {
    p = (async () => {
      const a = await sasViyaClient.get(href, { headers: { Accept: ARCHIVE_TYPE } }).catch(() => null);
      if (!a) {
        // Not kept: a failed read is tried again next time.
        archiveCache.delete(href);
        return null;
      }
      const ents = (a?.data?.entities ?? []) as CatalogInstance[];
      const tableEnt = ents.find((e) => e.id === tableId) ?? ents.find((e) => /table$/i.test(e.type));
      const columns = new Map<string, { name: string; label?: string; attributes: Attrs }>();
      for (const e of ents) {
        if (/column$|field$/i.test(e.type)) columns.set(e.name.toUpperCase(), { name: e.name, label: (e as CatalogInstance & { label?: string }).label || undefined, attributes: e.attributes ?? {} });
      }
      if (columns.size === 0) return null;
      const pv: ProfileVersion = {
        analysedAt: v.analysedAt!,
        runId: str(tableEnt?.attributes?.runId) || undefined,
        recordedAt: v.recordedAt,
        table: tableEnt?.attributes ?? {},
        description: tableEnt?.description ?? v.description,
        columns,
        source: 'catalog',
      };
      return pv;
    })();
    archiveCache.set(href, p);
    if (archiveCache.size > ARCHIVES_KEPT) archiveCache.delete(archiveCache.keys().next().value as string);
  }
  return p;
}

// --- Classifications, languages and keywords ---

/** A classification (formerly "semantic type"), as the catalog's semantic term describes it. */
export interface Classification {
  /** The classification id, e.g. E-MAIL, COUNTRY. */
  id: string;
  /** The semantic term instance's id (to link a column to it). */
  termInstanceId: string;
  label: string;
  description?: string;
  /** The privacy level the classification carries: private, sensitive, candidate, notSensitive… */
  privacy?: string;
}

/** A column's link to a classification: a suggestion with its score, or one a user set. */
export interface ClassificationLink extends Classification {
  linkId: string;
  score?: number;
  userAssigned: boolean;
}

const classCache = new Map<string, Promise<Classification | null>>();
let allClasses: Promise<Classification[]> | null = null;
registerViewCache('tablesCatalogClasses', () => {
  classCache.clear();
  allClasses = null;
});

const toClass = (c: CatalogInstance & { label?: string }): Classification => ({
  id: c.name,
  termInstanceId: c.id,
  label: c.label || c.name,
  description: c.description,
  privacy: str(c.attributes?.informationPrivacy) || undefined,
});

/** Every classification the catalog knows, by label (the choices for reclassifying). */
export function classificationChoices(): Promise<Classification[]> {
  if (!allClasses) {
    allClasses = (async () => {
      const r = await sasViyaClient.get('/catalog/instances', {
        params: { filter: "eq(type,'semanticTerm')", limit: 1000, sortBy: 'name' },
        headers: { Accept: 'application/json' },
      });
      return ((r.data?.items ?? []) as Array<CatalogInstance & { label?: string }>).map(toClass).sort((a, b) => a.label.localeCompare(b.label));
    })();
    allClasses.catch(() => {
      allClasses = null;
    });
  }
  return allClasses;
}

/**
 * Every classification link of these columns, by column id, the one a user
 * set first, then by score. SAS Data Governance keeps the suggestions and
 * marks the chosen one (attributes.userAssigned); the column's own
 * semanticTypeId is not changed by that, so the links decide what is shown.
 */
export async function columnClassifications(columnIds: string[]): Promise<Map<string, ClassificationLink[]>> {
  type Link = { id: string; endpoint1Id: string; endpoint2Id: string; attributes?: Attrs };
  const rels = await inChunks(columnIds, 100, async (chunk) =>
    (await relationshipsOf(`and(eq(definition,'semanticClassifications'),in(endpoint1Id,${chunk.map(q).join(',')}))`, 5000)) as Link[],
  );
  const missing = [...new Set(rels.map((r) => r.endpoint2Id))].filter((id) => !classCache.has(id));
  if (missing.length) {
    const load = collections(missing).then((items) => new Map(items.map((c) => [c.id, c as unknown as CatalogInstance & { label?: string }])));
    for (const id of missing) classCache.set(id, load.then((m) => (m.get(id) ? toClass(m.get(id)!) : null)));
    load.catch(() => missing.forEach((id) => classCache.delete(id)));
  }
  const out = new Map<string, ClassificationLink[]>();
  for (const r of rels) {
    const c = await classCache.get(r.endpoint2Id)!.catch(() => null);
    if (!c) continue;
    const list = out.get(r.endpoint1Id) ?? [];
    list.push({ ...c, linkId: r.id, score: num(r.attributes?.score) ?? undefined, userAssigned: r.attributes?.userAssigned === true });
    out.set(r.endpoint1Id, list);
  }
  for (const list of out.values()) list.sort((a, b) => Number(b.userAssigned) - Number(a.userAssigned) || (b.score ?? -1) - (a.score ?? -1));
  return out;
}

/**
 * The classification a column shows: the one a user set, else the column's
 * own (semanticTypeId). A suggestion the analysis did not assign is not shown
 * as the column's classification.
 */
export function shownClassification(links: ClassificationLink[] | undefined, semanticTypeId?: string): ClassificationLink | undefined {
  if (!links?.length) return undefined;
  const user = links.find((l) => l.userAssigned);
  if (user) return user.id === 'UNASSIGNED' ? undefined : user;
  return semanticTypeId && semanticTypeId !== 'UNASSIGNED' ? links.find((l) => l.id === semanticTypeId) : undefined;
}

const REL_JSON = { 'Content-Type': REL_TYPE, Accept: REL_TYPE };

async function putLink(linkId: string, userAssigned: boolean): Promise<void> {
  const head = await sasViyaClient.get(`/catalog/instances/${encodeURIComponent(linkId)}`, { headers: { Accept: REL_TYPE } });
  const etag = head.headers?.etag ?? head.headers?.ETag;
  const body = { ...head.data, attributes: { ...(head.data?.attributes ?? {}), userAssigned } };
  delete body.links;
  await sasViyaClient.put(`/catalog/instances/${encodeURIComponent(linkId)}`, body, { headers: { ...REL_JSON, ...(etag ? { 'If-Match': etag } : {}) } });
}

/**
 * Sets a column's classification as SAS Data Governance does: the chosen
 * classification's link is marked as set by a user (made when the column has
 * no link to it yet), any other user-set link is unmarked, and the suggestions
 * stay. Done this way it survives the next analysis (verified 2026-12-08).
 */
export async function setClassification(columnId: string, choice: Classification, current: ClassificationLink[]): Promise<void> {
  const existing = current.find((l) => l.termInstanceId === choice.termInstanceId);
  if (existing) {
    if (!existing.userAssigned) await putLink(existing.linkId, true);
  } else {
    await sasViyaClient.post(
      '/catalog/instances',
      {
        instanceType: 'relationship', definition: 'semanticClassifications', type: 'semanticClassifications',
        endpoint1Id: columnId, endpoint2Id: choice.termInstanceId, attributes: { userAssigned: true },
      },
      { headers: REL_JSON },
    );
  }
  for (const l of current) if (l.userAssigned && l.termInstanceId !== choice.termInstanceId) await putLink(l.linkId, false);
}

// --- Links into SAS Data Governance ---

/** The SAS Data Governance page of a catalog asset (table; for columns the same pattern is assumed). */
export const governanceUrl = (viyaUrl: string, instanceId: string) =>
  `${viyaUrl.replace(/\/+$/, '')}/SASDataGovernance/details/~fs~catalog~fs~instances~fs~${encodeURIComponent(instanceId)}`;

export interface LanguageShare {
  language: string;
  count: number;
  pct: number;
}

const langCache = new Map<string, Promise<LanguageShare[]>>();
registerViewCache('tablesCatalogLanguages', () => langCache.clear());

const languagesOf = (c?: Collection): LanguageShare[] =>
  (c?.attributes?.values ?? [])
    .filter((v) => v.include !== false)
    .map((v) => ({ language: str(v.languageIdentified), count: num(v.frequency) ?? 0, pct: num(v.frequencyPct) ?? 0 }))
    .filter((l) => l.language)
    .sort((a, b) => b.count - a.count);

/** The languages the analysis found in the table's text, with their counts (newest record). */
export function tableLanguages(tableId: string, latest = ''): Promise<LanguageShare[]> {
  const key = `${tableId}|${latest}`;
  let p = langCache.get(key);
  if (!p) {
    p = (async () => {
      const rels = await relationshipsOf(`and(eq(definition,'languageIDCollectionForDataSet'),eq(endpoint1Id,${q(tableId)}))`);
      const cols = await collections(rels.map((r) => r.endpoint2Id));
      return languagesOf(newestFirst(cols.map((c) => ({ at: c.attributes?.analysisTimeStamp ?? '', c })))[0]?.c);
    })();
    langCache.set(key, p);
    p.catch(() => langCache.delete(key));
  }
  return p;
}

// --- The metrics the Profile view compares ---

export interface MetricDef {
  key: string;
  /** Short name for tables and charts. */
  short: string;
  unit?: '%';
  /** Higher is better (for the change arrows); undefined when neither. */
  better?: 'up' | 'down';
  numericOnly?: boolean;
}

/** The column metrics worth following over time, in the order they are shown. */
export const COLUMN_METRICS: MetricDef[] = [
  { key: 'completenessPercent', short: 'Completeness', unit: '%', better: 'up' },
  { key: 'missingCount', short: 'Missing', better: 'down' },
  { key: 'cardinalityCount', short: 'Distinct' },
  { key: 'uniquenessPercent', short: 'Uniqueness', unit: '%' },
  { key: 'nOutliers', short: 'Outliers', better: 'down', numericOnly: true },
  { key: 'mean', short: 'Mean', numericOnly: true },
  { key: 'median', short: 'Median', numericOnly: true },
  { key: 'standardDeviation', short: 'Std dev', numericOnly: true },
  { key: 'min', short: 'Min', numericOnly: true },
  { key: 'max', short: 'Max', numericOnly: true },
  { key: 'mismatchedCount', short: 'Mismatched', better: 'down' },
  { key: 'blankValueCount', short: 'Blanks', better: 'down' },
];

export const TABLE_METRICS: MetricDef[] = [
  { key: 'completenessPercent', short: 'Completeness', unit: '%', better: 'up' },
  { key: 'rowCount', short: 'Rows' },
  { key: 'columnCount', short: 'Columns' },
  { key: 'dataSize', short: 'Size' },
  { key: 'dataQualityScore', short: 'Data quality score', better: 'up' },
];

/** Attributes that describe the record, not the data; left out of the metric lists. */
export const NOT_METRICS = new Set([
  'analysisTimeStamp', 'ordinalPosition', 'creator', 'editor', 'dateCreated', 'dateModified', 'runId', 'runStatus', 'reviewStatus',
  'source', 'sourceSystem', 'sourceName', 'sourceCaslib', 'CASLIB', 'SESSREF', 'accessor', 'dateAccessed', 'isLoaded', 'isView',
  'keywords', 'nlpTerms', 'nlpTags',
]);

/** Classifications that place data on a map (the catalog's "areas covered" come from columns like these). */
export const GEO_CLASSES = new Set(['COUNTRY', 'STATE/PROVINCE', 'STATE', 'PROVINCE', 'COUNTY', 'CITY', 'POSTAL CODE', 'LATITUDE', 'LONGITUDE', 'ADDRESS', 'DELIVERY ADDRESS']);

/** "private" → "Private", "notSensitive" → "Not sensitive". */
export const privacyLabel = (v?: string) => (v ? humanize(v) : '');
