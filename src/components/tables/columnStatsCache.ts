// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Column statistics computed this session, per table, column and filter. In
 * a module of its own, so a table view can drop them (Refresh) without
 * loading the statistics panel.
 */

import type { ColumnStats } from '../../api/tables/stats';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { registerViewCache } from '../../utils/viewCaches';

export const statsCache = new Map<string, Promise<ColumnStats>>();
registerViewCache('tablesColumnStats', () => statsCache.clear());

/** Drops the kept statistics of a table (after a reload or an edit). */
export function forgetColumnStats(t: TableRef): void {
  const prefix = `${tableKey(t)}|`;
  for (const k of [...statsCache.keys()]) if (k.startsWith(prefix)) statsCache.delete(k);
}
