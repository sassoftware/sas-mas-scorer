// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What the catalog says about each open table, read once and kept for two
 * minutes, so the Columns and Governance tabs (and coming back to a table)
 * do not read it again. An edit asks for a fresh read.
 */

import { readGovernance, type Governance } from '../../api/tables/catalog';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { registerViewCache } from '../../utils/viewCaches';

const TTL = 120_000;
const cache = new Map<string, { at: number; value: Promise<Governance> }>();
registerViewCache('tablesGovernance', () => cache.clear());

export function governanceOf(t: TableRef, fresh = false): Promise<Governance> {
  const key = tableKey(t);
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.value;
  const value = readGovernance(t);
  cache.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}
