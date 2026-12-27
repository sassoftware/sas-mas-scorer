// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * SAS Information Catalog for the Tables page: what the catalog holds about a
 * table and its columns (profile, terms, tags, contacts, notes, review
 * status), and the edits it allows, made as the signed-in user under their
 * own catalog permissions. Every write path here was tried on a scratch table
 * and undone (spike 7, 2026-12-07).
 *
 * Catalog facts the code relies on:
 * - relationship collections leave out the endpoint ids unless asked for the
 *   relationship item type (Accept-Item);
 * - a relationship POST takes one Accept type (a list is refused, 406);
 * - a tag is deleted by the catalog when its last member is removed, and
 *   tags cannot be filtered by member, so all tags are read (one call) and
 *   matched here;
 * - instance patches take json-patch `add` / `remove` only; the review
 *   statuses are the values of the dataStewardReviewStatus definition (none,
 *   approved, review, flagged, warning, other), and any other value is
 *   refused (400);
 * - a note entity needs a resourceId of its own.
 */

import { sasViyaClient } from '../client';
import { fetchAllPaginated } from '../paginate';
import type { TableRef } from '../../utils/tables/tableKey';
import { registerViewCache } from '../../utils/viewCaches';
import type { GlossaryTerm } from './glossary';
import { inChunks as chunked } from '../../utils/tables/chunks';

const REL_TYPE = 'application/vnd.sas.metadata.instance.relationship+json';
const ENTITY_TYPE = 'application/vnd.sas.metadata.instance.entity+json';
const TAG_TYPE = 'application/vnd.sas.metadata.tag+json';

export interface CatalogInstance {
  id: string;
  name: string;
  /** A column's SAS label (columns only). */
  label?: string;
  type: string;
  description?: string;
  resourceId?: string;
  createdBy?: string;
  creationTimeStamp?: string;
  modifiedBy?: string;
  modifiedTimeStamp?: string;
  attributes?: Record<string, unknown>;
}

interface Relationship {
  id: string;
  type?: string;
  definition?: string;
  endpoint1Id: string;
  endpoint2Id: string;
  createdBy?: string;
  creationTimeStamp?: string;
}

const q = (v: string) => `'${v.replace(/'/g, "\\'")}'`;

/** The catalog's resource id of a table. */
export function resourceUri(t: TableRef): string {
  return t.provider === 'cas'
    ? `/dataTables/dataSources/cas~fs~${t.server}~fs~${t.caslib}/tables/${t.name}`
    : `/dataTables/dataSources/Compute~fs~${t.contextId}~fs~${t.libref}/tables/${t.name}`;
}

async function instances(filter: string, limit = 1000): Promise<CatalogInstance[]> {
  const r = await sasViyaClient.get('/catalog/instances', { params: { filter, limit }, headers: { Accept: 'application/json' } });
  return (r.data?.items ?? []) as CatalogInstance[];
}

/**
 * Relationships that match the filter: all of them, a thousand a page (a
 * table can have more columns than one page holds), or the first `limit`.
 */
async function relationships(filter: string, limit?: number): Promise<Relationship[]> {
  const headers = { Accept: 'application/vnd.sas.collection+json', 'Accept-Item': REL_TYPE };
  if (limit !== undefined) {
    const r = await sasViyaClient.get('/catalog/instances', { params: { filter, limit }, headers });
    return (r.data?.items ?? []) as Relationship[];
  }
  return fetchAllPaginated<Relationship>('/catalog/instances', { params: { filter }, headers, pageSize: 1000, maxPages: 100 });
}

/** in(field, ids) filters, a hundred ids at a time, a few requests at once. */
function inChunks<T>(ids: readonly string[], run: (inList: string) => Promise<T[]>): Promise<T[]> {
  return chunked(ids, 100, (chunk) => run(chunk.map(q).join(',')));
}

// --- Reading ---

export interface TermRef {
  /** The relationship (to remove it). */
  relId: string;
  termId: string;
  name: string;
  description?: string;
  status?: string;
  /** To find the term in the glossary service. */
  termTypeId?: string;
  created?: string;
  assignedBy?: string;
  assignedAt?: string;
}

export interface NoteRef {
  relId: string;
  noteId: string;
  contents: string;
  createdBy?: string;
  createdAt?: string;
}

export interface ContactRef {
  relId: string;
  principalId: string;
  name: string;
  principalType?: string;
  addedBy?: string;
  addedAt?: string;
}

export interface CatalogColumn {
  instance: CatalogInstance;
  terms: TermRef[];
  notes: NoteRef[];
}

export interface TagRef {
  id: string;
  name: string;
}

export interface Governance {
  table: CatalogInstance | null;
  /** The record came from another compute context than the one in use. */
  fromOtherContext?: string;
  columns: CatalogColumn[];
  tableTerms: TermRef[];
  tableNotes: NoteRef[];
  contacts: ContactRef[];
  tags: TagRef[];
  /** When the table changed after its profile was made. */
  stale: boolean;
}

async function findTable(t: TableRef): Promise<{ table: CatalogInstance | null; fromOtherContext?: string }> {
  const [hit] = await instances(`eq(resourceId,${q(resourceUri(t))})`, 1);
  if (hit) return { table: hit };
  if (t.provider !== 'compute') return { table: null };
  // A Compute table is recorded once per context it was scanned in.
  const others = await instances(`and(eq(type,'sasTable'),eq(name,${q(t.name)}))`, 50);
  const same = others.find((o) => (o.resourceId ?? '').toUpperCase().includes(`~FS~${t.libref.toUpperCase()}/TABLES/`));
  return same ? { table: same, fromOtherContext: (same.resourceId ?? '').split('~fs~')[1] } : { table: null };
}

async function termsFor(assetIds: string[]): Promise<Map<string, TermRef[]>> {
  const rels = await inChunks(assetIds, (l) => relationships(`and(eq(definition,'glossaryTermAsset'),in(endpoint2Id,${l}))`));
  const termIds = [...new Set(rels.map((r) => r.endpoint1Id))];
  const terms = new Map((await inChunks(termIds, (l) => instances(`in(id,${l})`))).map((t) => [t.id, t]));
  const out = new Map<string, TermRef[]>();
  for (const r of rels) {
    const term = terms.get(r.endpoint1Id);
    const list = out.get(r.endpoint2Id) ?? [];
    list.push({
      relId: r.id, termId: r.endpoint1Id, name: term?.name ?? r.endpoint1Id, description: term?.description,
      status: term?.attributes?.status as string | undefined,
      termTypeId: term?.attributes?.termTypeId as string | undefined,
      created: term?.attributes?.dateCreated as string | undefined,
      assignedBy: r.createdBy, assignedAt: r.creationTimeStamp,
    });
    out.set(r.endpoint2Id, list);
  }
  return out;
}

async function notesFor(assetIds: string[]): Promise<Map<string, NoteRef[]>> {
  const rels = await inChunks(assetIds, (l) => relationships(`and(eq(definition,'assetNote'),in(endpoint1Id,${l}))`));
  const notes = new Map((await inChunks([...new Set(rels.map((r) => r.endpoint2Id))], (l) => instances(`in(id,${l})`))).map((n) => [n.id, n]));
  const out = new Map<string, NoteRef[]>();
  for (const r of rels) {
    const n = notes.get(r.endpoint2Id);
    const list = out.get(r.endpoint1Id) ?? [];
    list.push({
      relId: r.id, noteId: r.endpoint2Id, contents: String(n?.attributes?.contents ?? ''),
      createdBy: n?.createdBy, createdAt: n?.creationTimeStamp,
    });
    out.set(r.endpoint1Id, list);
  }
  return out;
}

async function contactsFor(tableId: string): Promise<ContactRef[]> {
  const rels = await relationships(`and(eq(definition,'assetContacts'),eq(endpoint1Id,${q(tableId)}))`);
  const ps = new Map((await inChunks(rels.map((r) => r.endpoint2Id), (l) => instances(`in(id,${l})`))).map((p) => [p.id, p]));
  return rels.map((r) => ({
    relId: r.id, principalId: r.endpoint2Id, name: ps.get(r.endpoint2Id)?.name ?? r.endpoint2Id,
    principalType: ps.get(r.endpoint2Id)?.attributes?.principalType as string | undefined,
    addedBy: r.createdBy, addedAt: r.creationTimeStamp,
  }));
}

// All tags with their members, read in one call and kept for a minute.
export interface FullTag {
  id: string;
  name: string;
  members?: { type?: string; template?: string; resources?: string[] };
}
let tagCache: { at: number; tags: Promise<FullTag[]> } | null = null;

export function allTags(fresh = false): Promise<FullTag[]> {
  if (!fresh && tagCache && Date.now() - tagCache.at < 60_000) return tagCache.tags;
  const tags = sasViyaClient
    .get('/catalog/tags', { params: { limit: 2000 }, headers: { Accept: 'application/vnd.sas.collection+json', 'Accept-Item': TAG_TYPE } })
    .then((r) => (r.data?.items ?? []) as FullTag[]);
  tagCache = { at: Date.now(), tags };
  tags.catch(() => {
    tagCache = null;
  });
  return tags;
}

registerViewCache('tablesCatalogTags', () => {
  tagCache = null;
});

/** Everything the catalog holds about a table, in a handful of calls. */
export async function readGovernance(t: TableRef): Promise<Governance> {
  const { table, fromOtherContext } = await findTable(t);
  if (!table) return { table: null, columns: [], tableTerms: [], tableNotes: [], contacts: [], tags: [], stale: false };
  const colRels = await relationships(`and(eq(definition,'dataSetDataFields'),eq(endpoint1Id,${q(table.id)}))`);
  const colIds = colRels.map((r) => r.endpoint2Id);
  const [cols, terms, notes, contacts, tags] = await Promise.all([
    inChunks(colIds, (l) => instances(`in(id,${l})`)),
    termsFor([table.id, ...colIds]),
    notesFor([table.id, ...colIds]),
    contactsFor(table.id),
    allTags(),
  ]);
  const a = table.attributes ?? {};
  const analysed = Date.parse(String(a.analysisTimeStamp ?? ''));
  const modified = Date.parse(String(a.dateModified ?? ''));
  return {
    table,
    fromOtherContext,
    columns: cols.map((c) => ({ instance: c, terms: terms.get(c.id) ?? [], notes: notes.get(c.id) ?? [] })),
    tableTerms: terms.get(table.id) ?? [],
    tableNotes: notes.get(table.id) ?? [],
    contacts,
    tags: tags.filter((g) => g.members?.resources?.includes(table.id)).map((g) => ({ id: g.id, name: g.name })),
    stale: Number.isFinite(analysed) && Number.isFinite(modified) && modified > analysed + 60_000,
  };
}

// --- Searching for things to add ---

export async function searchTerms(text: string): Promise<CatalogInstance[]> {
  const t = text.trim();
  if (!t) return [];
  return instances(`and(eq(type,'glossaryTerm'),contains(name,${q(t)}))`, 25);
}

/**
 * Glossary terms whose name contains the text (all terms, by name, when it is
 * empty), from the glossary service, with how many match in all.
 */
export async function searchGlossary(text: string, limit = 50): Promise<{ items: GlossaryTerm[]; total: number }> {
  const t = text.trim();
  const r = await sasViyaClient.get('/glossary/terms', {
    params: { ...(t ? { filter: `contains(name,${q(t)})` } : {}), sortBy: 'name', limit },
    headers: { Accept: 'application/json' },
  });
  const items = (r.data?.items ?? []) as GlossaryTerm[];
  return { items, total: Number(r.data?.count ?? items.length) };
}

/** Assigns a glossary term (from the glossary service) to a table or column, through the catalog's entry for the term. */
export async function assignGlossaryTerm(g: GlossaryTerm, assetId: string): Promise<void> {
  const c = await catalogTermFor(g);
  if (!c) throw new Error(`the catalog has no entry for the term ${g.name} yet`);
  await assignTerm(c.id, assetId);
}

export interface Identity {
  id: string;
  name: string;
  kind: 'user' | 'group';
}

export async function searchIdentities(text: string): Promise<Identity[]> {
  const t = text.trim();
  if (!t) return [];
  const filter = `or(contains(name,${q(t)}),contains(id,${q(t)}))`;
  const [users, groups] = await Promise.all([
    sasViyaClient.get('/identities/users', { params: { filter, limit: 10 }, headers: { Accept: 'application/json' } }).catch(() => null),
    sasViyaClient.get('/identities/groups', { params: { filter, limit: 10 }, headers: { Accept: 'application/json' } }).catch(() => null),
  ]);
  const list = (r: { data?: { items?: Array<{ id: string; name?: string }> } } | null, kind: Identity['kind']) =>
    (r?.data?.items ?? []).map((i) => ({ id: i.id, name: i.name || i.id, kind }));
  return [...list(users, 'user'), ...list(groups, 'group')];
}

// --- Glossary terms: where they are used ---

/** A table or column a term is assigned to. */
export interface TermAsset {
  id: string;
  name: string;
  /** casTable, sasTable, casColumn, sasColumn, … */
  type: string;
  isColumn: boolean;
  /** The table: the asset itself, or the table a column belongs to. */
  table?: { id: string; name: string; resource?: ReturnType<typeof parseResource> };
}

/** The catalog's glossaryTerm entity of a glossary term (same name, type and creation time). */
export async function catalogTermFor(g: { name: string; termTypeId?: string; creationTimeStamp?: string }): Promise<CatalogInstance | null> {
  const hits = await instances(`and(eq(type,'glossaryTerm'),eq(name,${q(g.name)}))`, 50);
  const same = (a: unknown) => typeof a === 'string' && !!g.creationTimeStamp && Date.parse(a) === Date.parse(g.creationTimeStamp);
  return (
    hits.find((h) => h.attributes?.termTypeId === g.termTypeId && same(h.attributes?.dateCreated)) ??
    hits.find((h) => same(h.attributes?.dateCreated)) ??
    (hits.length === 1 ? hits[0] : null)
  );
}

/** The tables and columns a term is assigned to (the first `limit`). */
export async function termAssets(catalogTermId: string, limit = 200): Promise<TermAsset[]> {
  const rels = await relationships(`and(eq(definition,'glossaryTermAsset'),eq(endpoint1Id,${q(catalogTermId)}))`, limit);
  const assets = await inChunks([...new Set(rels.map((r) => r.endpoint2Id))], (l) => instances(`in(id,${l})`));
  const isColumn = (a: CatalogInstance) => /column|field/i.test(a.type);
  const colIds = assets.filter(isColumn).map((a) => a.id);
  const owners = colIds.length
    ? await inChunks(colIds, (l) => relationships(`and(eq(definition,'dataSetDataFields'),in(endpoint2Id,${l}))`))
    : [];
  const ownerOf = new Map(owners.map((r) => [r.endpoint2Id, r.endpoint1Id]));
  const tableIds = [...new Set([...assets.filter((a) => !isColumn(a)).map((a) => a.id), ...owners.map((r) => r.endpoint1Id)])];
  const tables = new Map((await inChunks(tableIds, (l) => instances(`in(id,${l})`))).map((t) => [t.id, t]));
  const tableOf = (id: string | undefined) => {
    const t = id ? tables.get(id) : undefined;
    return t ? { id: t.id, name: t.name, resource: parseResource(t.resourceId ?? '') } : undefined;
  };
  return assets
    .map((a) => ({ id: a.id, name: a.name, type: a.type, isColumn: isColumn(a), table: tableOf(isColumn(a) ? ownerOf.get(a.id) : a.id) }))
    .sort((x, y) => (x.table?.name ?? x.name).localeCompare(y.table?.name ?? y.name) || x.name.localeCompare(y.name));
}

// --- Writing ---

async function createRelationship(definition: string, endpoint1Id: string, endpoint2Id: string): Promise<string> {
  const r = await sasViyaClient.post(
    '/catalog/instances',
    { instanceType: 'relationship', definition, type: definition, endpoint1Id, endpoint2Id },
    { headers: { 'Content-Type': REL_TYPE, Accept: REL_TYPE } },
  );
  return r.data.id as string;
}

async function deleteInstance(id: string): Promise<void> {
  await sasViyaClient.delete(`/catalog/instances/${encodeURIComponent(id)}`);
}

export const assignTerm = (termId: string, assetId: string) => createRelationship('glossaryTermAsset', termId, assetId);
export const removeRelationship = (relId: string) => deleteInstance(relId);

/** The principal record of a user or group, created when the catalog has none yet. */
async function principalFor(who: Identity): Promise<string> {
  const resourceId = `/identities/${who.kind === 'user' ? 'users' : 'groups'}/${who.id}`;
  const [hit] = await instances(`and(eq(type,'principal'),eq(resourceId,${q(resourceId)}))`, 1);
  if (hit) return hit.id;
  const r = await sasViyaClient.post(
    '/catalog/instances',
    { instanceType: 'entity', definition: 'principal', type: 'principal', name: who.id, resourceId, attributes: { principalType: who.kind } },
    { params: { onConflict: 'lookup' }, headers: { 'Content-Type': ENTITY_TYPE, Accept: ENTITY_TYPE } },
  );
  return r.data.id as string;
}

export async function addContact(tableId: string, who: Identity): Promise<void> {
  await createRelationship('assetContacts', tableId, await principalFor(who));
}

export async function addNote(assetId: string, contents: string): Promise<void> {
  const r = await sasViyaClient.post(
    '/catalog/instances',
    {
      instanceType: 'entity', definition: 'note', type: 'note', name: 'Note',
      resourceId: `/catalog/notes/${crypto.randomUUID()}`, attributes: { contents },
    },
    { headers: { 'Content-Type': ENTITY_TYPE, Accept: ENTITY_TYPE } },
  );
  const noteId = r.data.id as string;
  try {
    await createRelationship('assetNote', assetId, noteId);
  } catch (e) {
    await deleteInstance(noteId).catch(() => undefined);
    throw e;
  }
}

export async function deleteNote(note: NoteRef): Promise<void> {
  await deleteInstance(note.relId).catch(() => undefined);
  await deleteInstance(note.noteId);
}

export type ReviewStatus = string;

export interface ReviewStatusOption {
  value: ReviewStatus;
  label: string;
  description?: string;
}

const REVIEW_LABELS: Record<string, string> = {
  none: 'No status',
  approved: 'Approved',
  review: 'Needs review',
  flagged: 'Flagged',
  warning: 'Warning',
  other: 'Other',
};

/** The values as the catalog defined them on 2026-12-07, used when the definition cannot be read. */
const REVIEW_FALLBACK: ReviewStatusOption[] = [
  { value: 'none', label: 'No status', description: 'No review status.' },
  { value: 'approved', label: 'Approved', description: 'Reviewed and approved by a data steward.' },
  { value: 'review', label: 'Needs review', description: 'Needs review.' },
  { value: 'flagged', label: 'Flagged', description: 'Data has issues.' },
  { value: 'warning', label: 'Warning', description: 'Use with caution.' },
  { value: 'other', label: 'Other', description: 'Other.' },
];

export const reviewLabel = (v: string) => REVIEW_LABELS[v] ?? (v ? v[0].toUpperCase() + v.slice(1) : 'No status');

let reviewCache: Promise<ReviewStatusOption[]> | null = null;
registerViewCache('tablesReviewStatuses', () => {
  reviewCache = null;
});

/** The review statuses the catalog accepts, in its order, read from the dataStewardReviewStatus definition. */
export function reviewStatuses(): Promise<ReviewStatusOption[]> {
  if (reviewCache) return reviewCache;
  reviewCache = (async () => {
    try {
      const list = await sasViyaClient.get('/catalog/definitions', {
        params: { filter: "eq(name,'dataStewardReviewStatus')", limit: 1 },
        headers: { Accept: 'application/json' },
      });
      const id = list.data?.items?.[0]?.id as string | undefined;
      if (!id) return REVIEW_FALLBACK;
      const r = await sasViyaClient.get(`/catalog/definitions/${encodeURIComponent(id)}`, {
        headers: { Accept: 'application/vnd.sas.metadata.definition.attribute+json' },
      });
      const els = (r.data?.elementDefinitions ?? []) as Array<{ value?: string; description?: string; ordinal?: number }>;
      const out = els
        .filter((e) => e.value)
        .sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))
        .map((e) => ({ value: e.value!, label: reviewLabel(e.value!), description: e.description }));
      return out.length ? out : REVIEW_FALLBACK;
    } catch {
      return REVIEW_FALLBACK;
    }
  })();
  return reviewCache;
}

/** Patches an instance (json-patch `add` / `remove`), against its current ETag. */
async function patchInstance(instanceId: string, ops: Array<{ op: 'add' | 'remove'; path: string; value?: string }>): Promise<void> {
  const head = await sasViyaClient.get(`/catalog/instances/${encodeURIComponent(instanceId)}`, { headers: { Accept: ENTITY_TYPE } });
  const etag = head.headers?.etag ?? head.headers?.ETag;
  await sasViyaClient.patch(`/catalog/updates/instances/${encodeURIComponent(instanceId)}`, ops, {
    headers: { 'Content-Type': 'application/json-patch+json', Accept: ENTITY_TYPE, ...(etag ? { 'If-Match': etag } : {}) },
  });
}

/** Sets an attribute of an instance (json-patch `add` sets an existing value). */
export async function setAttribute(instanceId: string, name: string, value: string): Promise<void> {
  await patchInstance(instanceId, [{ op: 'add', path: `/attributes/${name}`, value }]);
}

/**
 * Sets the description of a table's record (the catalog keeps it in every
 * record version); an empty text removes it.
 */
export async function setDescription(instanceId: string, text: string): Promise<void> {
  const value = text.trim();
  await patchInstance(instanceId, value ? [{ op: 'add', path: '/description', value }] : [{ op: 'remove', path: '/description' }]);
}

export const setReviewStatus = (tableId: string, status: ReviewStatus) => setAttribute(tableId, 'reviewStatus', status);

/** Adds the table to a tag (made when no tag has that name). */
export async function addTag(tableId: string, name: string): Promise<void> {
  const tags = await allTags(true);
  const tag = tags.find((g) => g.name.toLowerCase() === name.trim().toLowerCase());
  if (!tag) {
    await sasViyaClient.post(
      '/catalog/tags',
      { name: name.trim(), members: { type: 'id', template: '/catalog/instances/{id}', resources: [tableId] } },
      { headers: { 'Content-Type': TAG_TYPE, Accept: TAG_TYPE } },
    );
  } else {
    await putMembers(tag.id, (m) => (m.includes(tableId) ? m : [...m, tableId]));
  }
  tagCache = null;
}

/** Takes the table out of a tag. The catalog deletes a tag left with no member. */
export async function removeTag(tableId: string, tagId: string): Promise<void> {
  await putMembers(tagId, (m) => m.filter((x) => x !== tableId));
  tagCache = null;
}

/** How many tables a tag has (to warn before its last one is removed). */
export async function tagSize(tagId: string): Promise<number> {
  const tags = await allTags();
  return tags.find((g) => g.id === tagId)?.members?.resources?.length ?? 0;
}

async function putMembers(tagId: string, change: (members: string[]) => string[]): Promise<void> {
  const r = await sasViyaClient.get(`/catalog/tags/${encodeURIComponent(tagId)}`, { headers: { Accept: TAG_TYPE } });
  const tag = r.data as FullTag;
  const etag = r.headers?.etag ?? r.headers?.ETag;
  await sasViyaClient.put(
    `/catalog/tags/${encodeURIComponent(tagId)}`,
    { id: tag.id, name: tag.name, members: { type: 'id', template: '/catalog/instances/{id}', resources: change(tag.members?.resources ?? []) } },
    { headers: { 'Content-Type': TAG_TYPE, ...(etag ? { 'If-Match': etag } : {}) } },
  );
}

// --- Analysis ---

export interface AnalysisJob {
  id: string;
  name: string;
  /** Present on a single job; the list leaves it out. */
  status?: string;
  createdBy?: string;
  creationTimeStamp?: string;
  endTimeStamp?: string;
}

/** Starts the catalog's analysis (profile) of a table. */
export async function runAnalysis(t: TableRef): Promise<AnalysisJob> {
  const r = await sasViyaClient.post(
    '/catalog/bots/adhocAnalysisJobs',
    {
      name: `${t.name} Ad Hoc Analysis Job`,
      description: 'Started from SAS MAS Scorer Tables',
      provider: 'TABLE-BOT',
      resources: [{ type: t.provider === 'cas' ? 'CASMEMTable' : 'SASTable', uri: resourceUri(t) }],
      jobParameters: {
        analyzeSentiment: '1', getNLPSemanticID: '1', identifyLanguage: '1', maskOffensive: '1',
        mineForKeywords: '1', ordinalColRange: '1-200', predictTopic: '0', dataLocale: '',
      },
    },
    { headers: { 'Content-Type': 'application/vnd.sas.metadata.bot.adhoc+json', Accept: 'application/vnd.sas.metadata.bot.adhoc+json' } },
  );
  return r.data as AnalysisJob;
}

export async function analysisJob(id: string): Promise<AnalysisJob> {
  const r = await sasViyaClient.get(`/catalog/bots/adhocAnalysisJobs/${encodeURIComponent(id)}`, {
    headers: { Accept: 'application/vnd.sas.metadata.bot.adhoc+json' },
  });
  return r.data as AnalysisJob;
}

/** Earlier analysis jobs for a table of this name (the jobs keep only the table name). */
export async function analysisJobs(tableName: string): Promise<AnalysisJob[]> {
  const r = await sasViyaClient.get('/catalog/bots/adhocAnalysisJobs', {
    params: { filter: `eq(name,${q(`${tableName} Ad Hoc Analysis Job`)})`, sortBy: 'creationTimeStamp:descending', limit: 50 },
    headers: { Accept: 'application/json' },
  });
  return (r.data?.items ?? []) as AnalysisJob[];
}

/**
 * When the table's profile was last written, or null. An analysis job's
 * status is often empty, and the profile lands on the table a little after
 * the job ends, so this time moving on is the sign that a new profile is in.
 */
export async function profileTime(t: TableRef): Promise<number | null> {
  const { table } = await findTable(t);
  const v = Date.parse(String(table?.attributes?.analysisTimeStamp ?? ''));
  return Number.isFinite(v) ? v : null;
}

/** A job status that means it will not finish. */
export const jobFailed = (status: string | undefined) => /fail|error|cancel/i.test(status ?? '');

// --- Finding tables everywhere ---

export interface FoundTable {
  /** Where the table is, as the catalog records it. */
  provider: 'cas' | 'compute';
  /** CAS server, or the compute context id the record was made in. */
  source: string;
  library: string;
  name: string;
  rowCount?: number;
  columnCount?: number;
  description?: string;
}

/** Parses a catalog resource id of a CAS or compute table. */
export function parseResource(uri: string): Omit<FoundTable, 'rowCount' | 'columnCount' | 'description'> | null {
  const m = /^\/dataTables\/dataSources\/(cas|Compute)~fs~([^/]+)~fs~([^/]+)\/tables\/([^?]+)/i.exec(uri);
  if (!m) return null;
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  return { provider: m[1].toLowerCase() === 'cas' ? 'cas' : 'compute', source: dec(m[2]), library: dec(m[3]), name: dec(m[4]) };
}

/** CAS and SAS tables in the catalog whose name or details match the text. */
export async function searchTables(text: string, limit = 30): Promise<FoundTable[]> {
  const q = text.trim();
  if (!q) return [];
  const r = await sasViyaClient.get('/catalog/search', { params: { q, indices: 'datasets', limit }, headers: { Accept: 'application/json' } });
  const out: FoundTable[] = [];
  const seen = new Set<string>();
  for (const it of (r.data?.items ?? []) as Array<{ name?: string; description?: string; attributes?: Record<string, unknown>; links?: Array<{ rel: string; href?: string; uri?: string }> }>) {
    const link = it.links?.find((l) => l.rel === 'resource');
    const p = parseResource(link?.uri ?? link?.href ?? '');
    if (!p) continue;
    const key = `${p.provider}|${p.source}|${p.library}|${p.name}`.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const n = (v: unknown) => (v === undefined || v === null || Number.isNaN(Number(v)) ? undefined : Number(v));
    out.push({ ...p, rowCount: n(it.attributes?.rowCount), columnCount: n(it.attributes?.columnCount), description: it.description });
  }
  return out;
}
