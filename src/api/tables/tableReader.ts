// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * One way to read a table on the Tables page, whether CAS or Compute: its
 * columns, the rows a filter leaves, and a block of rows under a filter and
 * sort.
 */

import type { TableRef } from '../../utils/tables/tableKey';
import type { GridColumn, SortKey } from '../../utils/tables/where';
import { casColumns, casCount, casRows } from './casViewer';
import { computeColumns, computeCount, computeRows } from './computeViewer';

export interface RowQuery {
  where: string;
  sort: readonly SortKey[];
}

export interface TableReader {
  columns(): Promise<GridColumn[]>;
  count(q: RowQuery): Promise<number>;
  /** Rows `start`..`start + limit - 1` (0-based), formatted text, in the order of `columns`. */
  rows(q: RowQuery, start: number, limit: number, columns: readonly GridColumn[]): Promise<string[][]>;
}

export function readerFor(t: TableRef): TableReader {
  if (t.provider === 'cas') {
    return {
      columns: () => casColumns(t.server, t.caslib, t.name),
      count: (q) => casCount(t.server, t.caslib, t.name, q.where || undefined),
      rows: (q, start, limit, columns) =>
        casRows(t.server, t.caslib, t.name, { start, limit, where: q.where || undefined, sort: q.sort, vars: columns.map((c) => c.name) }),
    };
  }
  return {
    columns: () => computeColumns(t.libref, t.name),
    count: (q) => computeCount(t.libref, t.name, q.where, q.sort),
    rows: (q, start, limit) => computeRows(t.libref, t.name, { start, limit, where: q.where, sort: q.sort }),
  };
}
