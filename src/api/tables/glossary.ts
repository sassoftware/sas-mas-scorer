// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The glossary service, for the term details of the Tables page: a term with
 * its definition, type, status and custom attributes; its parent, children
 * and related terms; and the labels of its type's attributes.
 *
 * The catalog and the glossary keep a term under different ids. A catalog
 * glossaryTerm entity carries the term's name, term type id and creation time
 * (attributes.dateCreated), which match the glossary term's name, termTypeId
 * and creationTimeStamp; that is how one is found from the other.
 */

import { sasViyaClient } from '../client';
import { registerViewCache } from '../../utils/viewCaches';

export interface GlossaryTerm {
  id: string;
  name: string;
  description?: string;
  definition?: string;
  parentId?: string;
  termTypeId?: string;
  termTypeLabel?: string;
  status?: string;
  isDraft?: boolean;
  assetCount?: number;
  /** Custom attributes, keyed by the term type's attribute id. */
  attributes?: Record<string, unknown>;
  createdBy?: string;
  creationTimeStamp?: string;
  modifiedBy?: string;
  modifiedTimeStamp?: string;
}

export interface TermType {
  id: string;
  name: string;
  label?: string;
  description?: string;
  attributes?: Array<{ name: string; label?: string; type?: string }>;
}

export interface TermRelation {
  relatedTermId: string;
  relatedTermName: string;
  typeName?: string;
  direction?: string;
}

const JSON_ACCEPT = { Accept: 'application/json' };
const q = (v: string) => `'${v.replace(/'/g, "\\'")}'`;

const terms = new Map<string, Promise<GlossaryTerm>>();
const types = new Map<string, Promise<TermType | null>>();
const byCatalog = new Map<string, Promise<GlossaryTerm | null>>();
registerViewCache('tablesGlossary', () => {
  terms.clear();
  types.clear();
  byCatalog.clear();
});

/** Keeps a promise in a cache unless it fails. */
function cached<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let p = map.get(key);
  if (!p) {
    p = load();
    map.set(key, p);
    p.catch(() => map.delete(key));
  }
  return p;
}

export function glossaryTerm(id: string): Promise<GlossaryTerm> {
  return cached(terms, id, async () => {
    const r = await sasViyaClient.get(`/glossary/terms/${encodeURIComponent(id)}`, { headers: JSON_ACCEPT });
    return r.data as GlossaryTerm;
  });
}

export function termType(id: string): Promise<TermType | null> {
  return cached(types, id, async () => {
    const r = await sasViyaClient.get(`/glossary/termTypes/${encodeURIComponent(id)}`, { headers: JSON_ACCEPT }).catch(() => null);
    return (r?.data as TermType) ?? null;
  });
}

/** One block of a term's child terms, by name; `text` keeps those whose name contains it. */
export async function termChildren(id: string, start: number, limit: number, text?: string): Promise<{ items: GlossaryTerm[]; total: number }> {
  const filter = text ? `and(eq(parentId,${q(id)}),contains(name,${q(text)}))` : `eq(parentId,${q(id)})`;
  const r = await sasViyaClient.get('/glossary/terms', {
    params: { filter, sortBy: 'name', start, limit },
    headers: JSON_ACCEPT,
  });
  const items = (r.data?.items ?? []) as GlossaryTerm[];
  for (const t of items) if (!terms.has(t.id)) terms.set(t.id, Promise.resolve(t));
  return { items, total: Number(r.data?.count ?? start + items.length) };
}

/** Terms linked to this one (dependency and the like), with the link's type. */
export async function termRelations(id: string): Promise<TermRelation[]> {
  const r = await sasViyaClient
    .get(`/glossary/terms/${encodeURIComponent(id)}/relationships`, { params: { limit: 500 }, headers: JSON_ACCEPT })
    .catch(() => null);
  return ((r?.data?.items ?? []) as TermRelation[]).filter((x) => x.relatedTermId);
}

/** What the catalog knows of a term, enough to find it in the glossary. */
export interface CatalogTermKey {
  catalogId: string;
  name: string;
  termTypeId?: string;
  created?: string;
}

/** The glossary term behind a catalog glossaryTerm entity, or null when there is none. */
export function glossaryTermFor(k: CatalogTermKey): Promise<GlossaryTerm | null> {
  return cached(byCatalog, k.catalogId, async () => {
    const r = await sasViyaClient.get('/glossary/terms', { params: { filter: `eq(name,${q(k.name)})`, limit: 50 }, headers: JSON_ACCEPT });
    const items = (r.data?.items ?? []) as GlossaryTerm[];
    const same = (a?: string, b?: string) => !!a && !!b && Date.parse(a) === Date.parse(b);
    const pick =
      items.find((t) => t.termTypeId === k.termTypeId && same(t.creationTimeStamp, k.created)) ??
      items.find((t) => same(t.creationTimeStamp, k.created)) ??
      (items.filter((t) => !k.termTypeId || t.termTypeId === k.termTypeId).length === 1
        ? items.find((t) => !k.termTypeId || t.termTypeId === k.termTypeId)
        : undefined) ??
      (items.length === 1 ? items[0] : undefined) ??
      null;
    if (pick && !terms.has(pick.id)) terms.set(pick.id, Promise.resolve(pick));
    return pick;
  });
}

/** The path from the top of the glossary down to the term's parent (at most 20 levels). */
export async function termAncestors(t: GlossaryTerm): Promise<GlossaryTerm[]> {
  const out: GlossaryTerm[] = [];
  let id = t.parentId;
  while (id && out.length < 20) {
    const p = await glossaryTerm(id).catch(() => null);
    if (!p) break;
    out.unshift(p);
    id = p.parentId;
  }
  return out;
}
