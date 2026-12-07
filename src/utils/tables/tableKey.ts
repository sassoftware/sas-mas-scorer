// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Identity of a table on the Tables page. A table is never known by its name
 * alone: a CAS table by server, caslib and name, a Compute table by the
 * compute context (its id, as the catalog keys it), libref and name. The key
 * stays the same across compute sessions, so open tabs and Recent survive a
 * new session.
 */

export type TableProvider = 'cas' | 'compute';

export interface CasTableRef {
  provider: 'cas';
  server: string;
  caslib: string;
  name: string;
}

export interface ComputeTableRef {
  provider: 'compute';
  /** Compute context id; the session that reads it is looked up from it. */
  contextId: string;
  /** Shown in place of the id. */
  contextName: string;
  libref: string;
  name: string;
}

export type TableRef = CasTableRef | ComputeTableRef;

/** The stable key: `cas:{server}/{caslib}/{table}` or `compute:{contextId}/{libref}/{table}`, upper-cased where SAS ignores case. */
export function tableKey(t: TableRef): string {
  return t.provider === 'cas'
    ? `cas:${t.server}/${t.caslib.toUpperCase()}/${t.name.toUpperCase()}`
    : `compute:${t.contextId}/${t.libref.toUpperCase()}/${t.name.toUpperCase()}`;
}

/** Where the table lives, outermost last: [library, source]. */
function qualifiers(t: TableRef): string[] {
  return t.provider === 'cas' ? [t.caslib, t.server] : [t.libref, t.contextName];
}

/** Full path for tooltips and headers: `cas-shared-default › CASUSER › HMEQ`. */
export function tablePath(t: TableRef): string {
  const [lib, source] = qualifiers(t);
  return `${source} › ${lib} › ${t.name}`;
}

/**
 * Display names for a set of tables: the bare name, plus the shortest
 * qualifier that tells apart tables of the same name (the library, then the
 * source too). The provider badge is shown beside the name, so a CAS table
 * and a Compute table of the same name in libraries of the same name differ
 * by the badge alone and get the source added only when the badge is the
 * same.
 */
export function displayNames(tables: readonly TableRef[]): Map<string, string> {
  const out = new Map<string, string>();
  const byName = new Map<string, TableRef[]>();
  for (const t of tables) {
    const n = t.name.toUpperCase();
    byName.set(n, [...(byName.get(n) ?? []), t]);
  }
  for (const group of byName.values()) {
    const unique = [...new Map(group.map((t) => [tableKey(t), t])).values()];
    if (unique.length === 1) {
      out.set(tableKey(unique[0]), unique[0].name);
      continue;
    }
    for (const t of unique) {
      const [lib] = qualifiers(t);
      const sameLib = unique.filter(
        (o) => o.provider === t.provider && qualifiers(o)[0].toUpperCase() === lib.toUpperCase(),
      );
      const parts = sameLib.length > 1 ? qualifiers(t) : [lib];
      out.set(tableKey(t), [t.name, ...parts].join(' · '));
    }
  }
  return out;
}

/** Parses a key back into its parts (the compute context name is not in the key). */
export function parseTableKey(key: string): { provider: TableProvider; source: string; library: string; name: string } | null {
  const m = /^(cas|compute):([^/]+)\/([^/]+)\/(.+)$/.exec(key);
  return m ? { provider: m[1] as TableProvider, source: m[2], library: m[3], name: m[4] } : null;
}

/** A caslib or a compute library, for its summary. */
export type LibraryRef =
  | { provider: 'cas'; server: string; caslib: string; sourceType?: string; description?: string }
  | { provider: 'compute'; contextId: string; contextName: string; libref: string; sourceType?: string };

/** `lib:cas:{server}/{CASLIB}` or `lib:compute:{contextId}/{LIBREF}`. */
export function libraryKey(l: LibraryRef): string {
  return l.provider === 'cas' ? `lib:cas:${l.server}/${l.caslib.toUpperCase()}` : `lib:compute:${l.contextId}/${l.libref.toUpperCase()}`;
}

export const libraryName = (l: LibraryRef): string => (l.provider === 'cas' ? l.caslib : l.libref);

/** `cas-shared-default › CASUSER`. */
export function libraryPath(l: LibraryRef): string {
  return l.provider === 'cas' ? `${l.server} › ${l.caslib}` : `${l.contextName} › ${l.libref}`;
}

/** A table of a library. */
export function tableIn(l: LibraryRef, name: string): TableRef {
  return l.provider === 'cas'
    ? { provider: 'cas', server: l.server, caslib: l.caslib, name }
    : { provider: 'compute', contextId: l.contextId, contextName: l.contextName, libref: l.libref, name };
}
