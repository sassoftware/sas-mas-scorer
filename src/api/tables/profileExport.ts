// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The profile history of a table as one long table: a row per analysis and
 * column, plus a row per analysis for the table itself (COLUMN_NAME
 * "_TABLE_"). It can be saved to a caslib (as the signed-in user, in the
 * page's own CAS session, then promoted and saved so it outlives the
 * session) or taken as CSV.
 *
 * Only what the catalog kept is written: the analyses its record history
 * still has (and the app's own snapshots, when recorded). Governance links
 * (terms, notes) are the current ones; the catalog does not version them.
 */

import { casAction, casUpload, listCasServers } from './casViewer';
import type { Governance } from './catalog';
import { COLUMN_METRICS, num, str, type Classification, type ProfileVersion, type RecordVersion } from './profile';

export interface ExportColumn {
  name: string;
  type: 'double' | 'varchar';
  label: string;
}

const TEXT_ATTRS: Array<[string, string]> = [
  ['statisticalScale', 'Statistical scale'],
  ['actualDataType', 'Actual data type'],
  ['dataType', 'Data definition'],
  ['semanticTypeId', 'Classification id'],
  ['informationPrivacy', 'Information privacy suggestion'],
  ['mostCommonValue', 'Most common value'],
  ['leastCommonValue', 'Least common value'],
  ['languagesIdentified', 'Identified languages'],
];

const EXTRA_NUMS: Array<[string, string]> = [
  ['ordinalPosition', 'Ordinal position'],
  ['quantiles25', 'Quantile 25%'],
  ['quantiles50', 'Quantile 50%'],
  ['quantiles75', 'Quantile 75%'],
  ['skewness', 'Skewness'],
  ['kurtosis', 'Kurtosis'],
  ['charsMinCount', 'Minimum characters'],
  ['charsMaxCount', 'Maximum characters'],
  ['rawLength', 'Length'],
  ['semanticTypeScore', 'Classification score'],
  ['pctRowsPositiveSentiment', 'Positive sentiment %'],
  ['pctRowsNegativeSentiment', 'Negative sentiment %'],
];

/** SAS-safe upper-case name from an attribute key: completenessPercent → COMPLETENESS_PERCENT. */
const colName = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9_]/g, '_').toUpperCase().slice(0, 32);

export function exportColumns(): ExportColumn[] {
  return [
    { name: 'TABLE_PATH', type: 'varchar', label: 'Table' },
    { name: 'ANALYSED_AT', type: 'varchar', label: 'Analysis time (UTC)' },
    { name: 'SOURCE', type: 'varchar', label: 'Where the profile came from' },
    { name: 'RUN_ID', type: 'varchar', label: 'Analysis run id' },
    { name: 'REVIEW_STATUS', type: 'varchar', label: 'Review status at that analysis' },
    { name: 'TABLE_DESCRIPTION', type: 'varchar', label: 'Table description at that analysis' },
    { name: 'TABLE_ROWS', type: 'double', label: 'Rows' },
    { name: 'TABLE_COLUMNS', type: 'double', label: 'Columns' },
    { name: 'TABLE_SIZE', type: 'double', label: 'Data size in bytes' },
    { name: 'TABLE_COMPLETENESS', type: 'double', label: 'Table completeness %' },
    { name: 'TABLE_PRIVACY', type: 'varchar', label: 'Table information privacy' },
    { name: 'COLUMN_NAME', type: 'varchar', label: 'Column (_TABLE_ for the table row)' },
    { name: 'COLUMN_LABEL', type: 'varchar', label: 'Column label' },
    ...COLUMN_METRICS.map((m) => ({ name: colName(m.key), type: 'double' as const, label: m.short })),
    ...EXTRA_NUMS.map(([k, l]) => ({ name: colName(k), type: 'double' as const, label: l })),
    ...TEXT_ATTRS.map(([k, l]) => ({ name: colName(k), type: 'varchar' as const, label: l })),
    { name: 'CLASSIFICATION', type: 'varchar', label: 'Classification (current)' },
    { name: 'CURRENT_TERMS', type: 'varchar', label: 'Glossary terms (current)' },
    { name: 'CURRENT_NOTES', type: 'double', label: 'Notes (current)' },
  ];
}

export type ExportRow = Record<string, string | number | null>;

/** The rows: per analysis (newest first), the table row then one row per column. */
export function exportRows(
  tablePath: string,
  analyses: ProfileVersion[],
  versions: RecordVersion[],
  g: Governance | null,
  classes: Map<string, Classification[]>,
): ExportRow[] {
  const byName = new Map((g?.columns ?? []).map((c) => [c.instance.name.toUpperCase(), c]));
  const out: ExportRow[] = [];
  for (const a of analyses) {
    // The review status the record had when this analysis was its newest.
    const v = versions.find((x) => x.analysedAt === a.analysedAt);
    const t = a.table;
    const base: ExportRow = {
      TABLE_PATH: tablePath,
      ANALYSED_AT: a.analysedAt,
      SOURCE: a.source === 'app' ? 'app history' : 'catalog',
      RUN_ID: a.runId ?? '',
      REVIEW_STATUS: str(t.reviewStatus) || v?.reviewStatus || '',
      TABLE_DESCRIPTION: a.description ?? v?.description ?? '',
      TABLE_ROWS: num(t.rowCount),
      TABLE_COLUMNS: num(t.columnCount),
      TABLE_SIZE: num(t.dataSize),
      TABLE_COMPLETENESS: num(t.completenessPercent),
      TABLE_PRIVACY: str(t.informationPrivacy),
    };
    out.push({ ...base, COLUMN_NAME: '_TABLE_' });
    const cols = [...a.columns.values()].sort((x, y) => (num(x.attributes.ordinalPosition) ?? 1e9) - (num(y.attributes.ordinalPosition) ?? 1e9));
    for (const c of cols) {
      const at = c.attributes;
      const live = byName.get(c.name.toUpperCase());
      const row: ExportRow = { ...base, COLUMN_NAME: c.name, COLUMN_LABEL: c.label ?? (live?.instance as { label?: string } | undefined)?.label ?? '' };
      for (const m of COLUMN_METRICS) row[colName(m.key)] = num(at[m.key]);
      for (const [k] of EXTRA_NUMS) row[colName(k)] = num(at[k]);
      for (const [k] of TEXT_ATTRS) row[colName(k)] = str(at[k]);
      const cl = live ? classes.get(live.instance.id) ?? [] : [];
      const primary = cl.find((x) => x.id === str(at.semanticTypeId)) ?? cl[0];
      row.CLASSIFICATION = primary ? primary.label : '';
      row.CURRENT_TERMS = (live?.terms ?? []).map((x) => x.name).join('; ');
      row.CURRENT_NOTES = live ? live.notes.length : null;
      out.push(row);
    }
  }
  return out;
}

const csvCell = (v: string | number | null | undefined) =>
  v === null || v === undefined || v === '' ? '' : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : `"${String(v).replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;

export function toExportCsv(cols: ExportColumn[], rows: ExportRow[]): string {
  return `${cols.map((c) => c.name).join(',')}\n${rows.map((r) => cols.map((c) => csvCell(r[c.name])).join(',')).join('\n')}\n`;
}

/** SAS name rules for the target table. */
export const tableNameProblem = (name: string) =>
  !name ? 'Give the table a name.' : !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(name) ? 'Use up to 32 letters, digits or underscores, not starting with a digit.' : null;

/**
 * Saves the rows as caslib.name: loaded into the page's CAS session, written
 * to the caslib as a global (promoted) table, and saved as name.sashdat so it
 * outlives a CAS restart. An existing table of that name is replaced only
 * when `replace` is set.
 */
export async function saveExportTable(caslib: string, name: string, cols: ExportColumn[], rows: ExportRow[], replace: boolean): Promise<void> {
  const servers = await listCasServers();
  const srv = servers[0]?.name;
  if (!srv) throw new Error('No CAS server is available.');
  const exists = Number((await casAction(srv, 'table.tableExists', { caslib, name }))?.results?.exists ?? 0) > 0;
  if (exists && !replace) throw new Error(`${caslib}.${name} already exists.`);
  await casUpload(srv, toExportCsv(cols, rows), {
    casout: { caslib: 'casuser', name: '_mss_profile_export', replace: true },
    importOptions: { fileType: 'csv', getNames: true, vars: cols.map((c) => ({ name: c.name, type: c.type, label: c.label })) },
  });
  if (exists) await casAction(srv, 'table.dropTable', { caslib, name, quiet: true });
  await casAction(srv, 'table.promote', { caslib: 'casuser', name: '_mss_profile_export', target: name, targetLib: caslib, drop: true });
  await casAction(srv, 'table.save', { table: { caslib, name }, caslib, name: `${name}.sashdat`, replace: true });
}
