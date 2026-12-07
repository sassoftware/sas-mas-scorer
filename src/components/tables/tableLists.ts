// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Favorite and recently opened tables, kept in this browser per SAS Viya
 * server, so a table one works with is one click away on the next visit.
 */

import { getSasViyaUrl } from '../../api/client';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import type { TableMeta } from './SourceTree';

export interface ListedTable {
  key: string;
  ref: TableRef;
  meta: TableMeta;
  at: number;
}

const MAX_RECENT = 12;
const MAX_FAVORITES = 100;

const storeKey = (list: 'favorites' | 'recent') => `mas-scorer:tables:${list}:${getSasViyaUrl()}`;

function read(list: 'favorites' | 'recent'): ListedTable[] {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(list)) ?? '[]');
    return Array.isArray(v) ? (v as ListedTable[]).filter((x) => x && x.key && x.ref) : [];
  } catch {
    return [];
  }
}

function write(list: 'favorites' | 'recent', items: ListedTable[]): void {
  try {
    localStorage.setItem(storeKey(list), JSON.stringify(items));
  } catch {
    // storage full or off: the lists just are not kept
  }
  listeners.forEach((l) => l());
}

const listeners = new Set<() => void>();

/** Calls back when either list changes; returns the unsubscribe. */
export function onListsChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export const favorites = (): ListedTable[] => read('favorites');
export const recent = (): ListedTable[] => read('recent');
export const isFavorite = (ref: TableRef): boolean => favorites().some((f) => f.key === tableKey(ref));

export function toggleFavorite(ref: TableRef, meta: TableMeta): boolean {
  const key = tableKey(ref);
  const all = favorites();
  if (all.some((f) => f.key === key)) {
    write('favorites', all.filter((f) => f.key !== key));
    return false;
  }
  write('favorites', [...all, { key, ref, meta, at: Date.now() }].slice(-MAX_FAVORITES));
  return true;
}

export function touchRecent(ref: TableRef, meta: TableMeta): void {
  const key = tableKey(ref);
  write('recent', [{ key, ref, meta, at: Date.now() }, ...recent().filter((r) => r.key !== key)].slice(0, MAX_RECENT));
}

export function clearRecent(): void {
  write('recent', []);
}
