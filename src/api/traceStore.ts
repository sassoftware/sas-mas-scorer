// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Writing and reading the stored records pair in CAS (utils/trace/storedTable.ts):
 * <base>, <base>_TRACE and the policy in <base>_SETTINGS, all in one caslib.
 *
 * Each call runs in a short CAS session (casSession.ts). The CSV built in
 * the browser is loaded into the session with table.upload, then appended to
 * the table, or the table is created and made global (promoted). Both target
 * tables are checked before either is written, so a run whose columns do not
 * fit leaves the tables as they were.
 */

import { SAS_NAME, withCasSession, type CasAction, type CasUpload } from './casSession';
import { parsePolicy, type RecordPolicy } from '../utils/trace/recordPolicy';
import {
  importVars,
  SETTINGS_SUFFIX,
  tableCsv,
  TRACE_SUFFIX,
  type StoredColumn,
  type StoredPair,
  type StoredTable,
} from '../utils/trace/storedTable';

export interface PairTarget {
  caslib: string;
  /** The records table; the others take its name with _TRACE and _SETTINGS. */
  base: string;
  server?: string;
}

/**
 * The caslib as the DATA step names it. CAS Management lists the personal
 * caslib as CASUSER(<user>); in a session it is CASUSER, which is always the
 * signed-in user's own.
 */
export const casLibRef = (caslib: string): string => (/^CASUSER\(.*\)$/i.test(caslib) ? 'CASUSER' : caslib);

/** The longest base name: base + _SETTINGS must still be a SAS name (32 characters). */
export const MAX_BASE_LENGTH = 32 - SETTINGS_SUFFIX.length;

export function checkTarget(target: PairTarget): string | null {
  if (!SAS_NAME.test(target.caslib)) return `${target.caslib} is not a CAS library name the app can use.`;
  if (!SAS_NAME.test(target.base) || target.base.length > MAX_BASE_LENGTH) {
    return `The table name must be a SAS name of at most ${MAX_BASE_LENGTH} characters (letters, digits and _), so that ${SETTINGS_SUFFIX} still fits.`;
  }
  return null;
}

const names = (t: PairTarget) => ({
  records: t.base,
  trace: `${t.base}${TRACE_SUFFIX}`,
  settings: `${t.base}${SETTINGS_SUFFIX}`,
});

/** A target table's columns do not match the records being written. */
export class ColumnMismatchError extends Error {
  constructor(
    public readonly table: string,
    public readonly missing: string[],
    public readonly extra: string[],
    public readonly retyped: string[],
  ) {
    super(
      `${table} has other columns than these records` +
        [
          missing.length ? `; not in the table: ${missing.join(', ')}` : '',
          extra.length ? `; only in the table: ${extra.join(', ')}` : '',
          retyped.length ? `; other type: ${retyped.join(', ')}` : '',
        ].join('') +
        '. The decision’s signature or the masks may have changed: write to a new table.',
    );
  }
}

async function exists(action: CasAction, caslib: string, name: string): Promise<boolean> {
  const r = await action('table.tableExists', { caslib, name });
  return (r?.results?.exists ?? 0) > 0;
}

/** Column name (lower case) → 'double' | 'varchar' of a CAS table. */
async function columnTypes(action: CasAction, caslib: string, name: string): Promise<Map<string, string>> {
  const r = await action('table.columnInfo', { table: { caslib, name } });
  const info = r?.results?.ColumnInfo;
  const schema: Array<{ name: string }> = info?.schema ?? [];
  const col = schema.findIndex((c) => c.name === 'Column');
  const typ = schema.findIndex((c) => c.name === 'Type');
  const out = new Map<string, string>();
  for (const row of (info?.rows ?? []) as unknown[][]) {
    const t = String(row[typ] ?? '').toLowerCase();
    out.set(String(row[col]).toLowerCase(), t === 'double' ? 'double' : 'varchar');
  }
  return out;
}

function compare(table: string, have: Map<string, string>, want: readonly StoredColumn[]): ColumnMismatchError | null {
  const missing: string[] = [];
  const retyped: string[] = [];
  const wanted = new Set<string>();
  for (const c of want) {
    const key = c.name.toLowerCase();
    wanted.add(key);
    const t = have.get(key);
    if (t === undefined) missing.push(c.name);
    else if (t !== c.type) retyped.push(`${c.name} (${t}, now ${c.type})`);
  }
  const extra = [...have.keys()].filter((k) => !wanted.has(k));
  return missing.length || extra.length || retyped.length ? new ColumnMismatchError(table, missing, extra, retyped) : null;
}

async function stage(upload: CasUpload, table: StoredTable, name: string) {
  await upload(tableCsv(table), {
    casout: { caslib: 'casuser', name, replace: true },
    importOptions: { fileType: 'csv', getNames: true, vars: importVars(table) },
  });
}

const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

async function deleteOlder(action: CasAction, caslib: string, name: string, cutoff: string): Promise<number> {
  const r = await action('table.deleteRows', { table: { caslib, name, where: `_scored_at < ${quote(cutoff)}` } });
  return Number(r?.results?.RowsDeleted ?? r?.results?.rowsDeleted ?? 0) || 0;
}

async function saveToSource(action: CasAction, caslib: string, name: string) {
  await action('table.save', { table: { caslib, name }, caslib, name: `${name}.sashdat`, replace: true });
}

export interface WriteOutcome {
  /** True when the tables existed and the records were appended. */
  appended: boolean;
  records: number;
  traceRows: number;
  /** Rows removed by the keep-for period, or null when the policy keeps rows for ever. */
  removed: { records: number; trace: number } | null;
  /** Saved to the caslib's data source as .sashdat. */
  saved: boolean;
}

/**
 * Write the pair and the policy. The policy goes to <base>_SETTINGS when it
 * differs from what is there (or nothing is), so later writers apply it.
 */
export async function writeStoredPair(
  target: PairTarget,
  pair: StoredPair,
  policy: RecordPolicy,
  options: { cutoff: string | null; save: boolean; onStatus?: (text: string) => void },
): Promise<WriteOutcome> {
  const problem = checkTarget(target);
  if (problem) throw new Error(problem);
  const n = names(target);
  const say = options.onStatus ?? (() => undefined);
  return withCasSession(async (action, upload) => {
    say('Loading the records into CAS...');
    await stage(upload, pair.records, '_mss_rec_stage');
    if (pair.trace.rows.length > 0) await stage(upload, pair.trace, '_mss_trc_stage');

    const recExists = await exists(action, target.caslib, n.records);
    const trcExists = await exists(action, target.caslib, n.trace);
    if (recExists) {
      const m = compare(n.records, await columnTypes(action, target.caslib, n.records), pair.records.columns);
      if (m) throw m;
    }
    if (trcExists) {
      const m = compare(n.trace, await columnTypes(action, target.caslib, n.trace), pair.trace.columns);
      if (m) throw m;
    }

    say(recExists ? 'Appending...' : 'Creating the tables...');
    const into = (name: string, stageName: string, append: boolean) =>
      action('datastep.runCode', {
        code: append
          ? `data ${target.caslib}.${name}(append=yes); set casuser.${stageName}; run;`
          : `data ${target.caslib}.${name}(promote=yes); set casuser.${stageName}; run;`,
      });
    await into(n.records, '_mss_rec_stage', recExists);
    if (pair.trace.rows.length > 0) await into(n.trace, '_mss_trc_stage', trcExists);

    const settingsJson = JSON.stringify(policy);
    const current = await readPolicyIn(action, target.caslib, n.settings);
    if (current === null || JSON.stringify(current) !== settingsJson) {
      say('Saving the settings...');
      await writePolicyIn(action, upload, target.caslib, n.settings, settingsJson);
    }

    let removed: WriteOutcome['removed'] = null;
    if (options.cutoff) {
      say('Removing rows past the keep-for period...');
      removed = {
        records: await deleteOlder(action, target.caslib, n.records, options.cutoff),
        trace: (await exists(action, target.caslib, n.trace)) ? await deleteOlder(action, target.caslib, n.trace, options.cutoff) : 0,
      };
    }

    if (options.save) {
      say('Saving to the data source...');
      await saveToSource(action, target.caslib, n.records);
      if (await exists(action, target.caslib, n.trace)) await saveToSource(action, target.caslib, n.trace);
      await saveToSource(action, target.caslib, n.settings);
    }
    return {
      appended: recExists,
      records: pair.records.rows.length,
      traceRows: pair.trace.rows.length,
      removed,
      saved: options.save,
    };
  }, target.server);
}

async function readPolicyIn(action: CasAction, caslib: string, name: string): Promise<RecordPolicy | null> {
  if (!(await exists(action, caslib, name))) return null;
  const r = await action('table.fetch', { table: { caslib, name, where: "setting = 'policy'" }, to: 1, maxRows: 1, index: false });
  const fetch = r?.results?.Fetch;
  const schema: Array<{ name: string }> = fetch?.schema ?? [];
  const v = schema.findIndex((c) => c.name.toLowerCase() === 'value');
  const row = (fetch?.rows ?? [])[0] as unknown[] | undefined;
  return row && v >= 0 ? parsePolicy(String(row[v])) : null;
}

async function writePolicyIn(
  action: CasAction,
  upload: CasUpload,
  caslib: string,
  name: string,
  json: string,
) {
  const table: StoredTable = {
    columns: [{ name: 'setting', type: 'varchar' }, { name: 'value', type: 'varchar' }],
    rows: [['policy', json]],
  };
  await stage(upload, table, '_mss_set_stage');
  await action('table.dropTable', { caslib, name, quiet: true });
  await action('datastep.runCode', { code: `data ${caslib}.${name}(promote=yes); set casuser._mss_set_stage; run;` });
}

/** The policy kept beside a records table, or null when there is none (or the table is not one of these). */
export function readPolicy(target: PairTarget): Promise<RecordPolicy | null> {
  const problem = checkTarget(target);
  if (problem) return Promise.reject(new Error(problem));
  return withCasSession((action) => readPolicyIn(action, target.caslib, names(target).settings), target.server);
}

/** Remove rows older than the cutoff from both tables now (the "purge" on demand). */
export function purgeOlder(target: PairTarget, cutoff: string): Promise<{ records: number; trace: number }> {
  const problem = checkTarget(target);
  if (problem) return Promise.reject(new Error(problem));
  const n = names(target);
  return withCasSession(async (action) => ({
    records: (await exists(action, target.caslib, n.records)) ? await deleteOlder(action, target.caslib, n.records, cutoff) : 0,
    trace: (await exists(action, target.caslib, n.trace)) ? await deleteOlder(action, target.caslib, n.trace, cutoff) : 0,
  }), target.server);
}
