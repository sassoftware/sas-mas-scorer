// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CAS tables loaded into this page's own CAS session (the Load button on a
 * table that is only saved in its caslib). The catalog of tables still lists
 * them as not loaded, because nothing is promoted and no one else sees them;
 * the table tree and the library summary read this to show them as loaded
 * here, and opening one again reads it without asking to load it. When the
 * session ends (idle, sign-out), so do its tables, and they are forgotten.
 */

import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { onCasSessionEnded } from '../../api/tables/casViewer';

const loaded = new Set<string>();
const listeners = new Set<() => void>();

export const isLoadedHere = (t: TableRef): boolean => t.provider === 'cas' && loaded.has(tableKey(t));

export function markLoadedHere(t: TableRef): void {
  const key = tableKey(t);
  if (loaded.has(key)) return;
  loaded.add(key);
  listeners.forEach((f) => f());
}

// The session is gone, and the tables loaded into it with it.
onCasSessionEnded((server) => {
  const prefix = server === null ? 'cas:' : `cas:${server}/`;
  let changed = false;
  for (const key of [...loaded]) {
    if (!key.startsWith(prefix)) continue;
    loaded.delete(key);
    changed = true;
  }
  if (changed) listeners.forEach((f) => f());
});

export function onLoadedHere(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
