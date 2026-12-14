// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { SAS_NAME, withCasSession } from './casSession';

/** Where an app writes its run log: a CAS library and table. */
export interface RunLogTarget {
  caslib: string;
  table: string;
  /** CAS server; the first one when unset. */
  server?: string;
}

/** One logged run. Fixed columns, so the table keeps working when the app or module changes. */
export interface RunLogRow {
  app_name: string;
  app_id: string;
  module: string;
  step: string;
  ran_at: string;
  user_id: string;
  status: 'completed' | 'failed';
  message: string;
  latency_ms: number;
  /** The inputs sent and the results returned, as JSON text. */
  inputs: string;
  outputs: string;
}

export { SAS_NAME };

/** A CSV cell: quoted, inner quotes doubled, line breaks as spaces (one line per row). */
function csvCell(value: string | number): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  return `"${value.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
}

/**
 * The row as a two-line CSV, and the column types to load it with: text
 * columns as varchar whatever the value looks like (an empty message must
 * not become a number), so a later row appends to the same columns.
 */
export function runLogCsv(row: RunLogRow): { csv: string; vars: Array<{ name: string; type: 'varchar' | 'double' }> } {
  const entries = Object.entries(row) as [string, string | number][];
  return {
    csv: `${entries.map(([k]) => k).join(',')}\n${entries.map(([, v]) => csvCell(v)).join(',')}\n`,
    vars: entries.map(([name, v]) => ({ name, type: typeof v === 'number' ? 'double' : 'varchar' })),
  };
}

/**
 * Append one row to the log table through a short CAS session (casProxy):
 * the row is loaded into the session as CSV (table.upload, so the inputs and
 * outputs are kept whole, however long), then appended to the table, or the
 * table is created and made global (promoted) on the first run. The session
 * is ended afterwards. Rejects with CAS's message when something fails; the
 * caller decides what to show.
 */
export async function appendRunLog(target: RunLogTarget, row: RunLogRow): Promise<void> {
  if (!SAS_NAME.test(target.caslib) || !SAS_NAME.test(target.table)) {
    throw new Error(`${target.caslib}.${target.table} is not a CAS library and table name the log can use.`);
  }
  await withCasSession(async (action, upload) => {
    const { csv, vars } = runLogCsv(row);
    await upload(csv, {
      casout: { caslib: 'casuser', name: '_mss_log_row', replace: true },
      importOptions: { fileType: 'csv', getNames: true, vars },
    });
    const exists = (await action('table.tableExists', { caslib: target.caslib, name: target.table }))?.results?.exists;
    const into = `${target.caslib}.${target.table}`;
    await action('datastep.runCode', {
      code: exists
        ? `data ${into}(append=yes); set casuser._mss_log_row; run;`
        : `data ${into}(promote=yes); set casuser._mss_log_row; run;`,
    });
  }, target.server);
}
