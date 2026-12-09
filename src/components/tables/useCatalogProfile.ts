// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The catalog profile of one open table, read once and shared by its views
 * (Data, Columns, Profile, Governance): metric labels, every version of the
 * catalog record, one profile per analysis (the catalog's history, and the
 * app's own snapshots when recorded), and every column's classification
 * links. Keyed by the table and its latest analysis, so a new analysis is
 * read afresh.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CatalogColumn, Governance } from '../../api/tables/catalog';
import {
  columnClassifications, metricLabels, num, profileVersions, recordVersions, shownClassification, str,
  type Attrs, type ClassificationLink, type MetricLabel, type ProfileVersion, type RecordVersion,
} from '../../api/tables/profile';
import { historySettings, readHistory } from '../../api/tables/history';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { registerViewCache } from '../../utils/viewCaches';

export interface CatalogProfile {
  /** True while versions, analyses or classifications are being read. */
  loading: boolean;
  error: string | null;
  labels: Map<string, MetricLabel>;
  /** Every record version, newest first. */
  versions: RecordVersion[];
  /** One profile per analysis, newest first; the live read stands in for the latest. */
  analyses: ProfileVersion[];
  latest: ProfileVersion | null;
  /** The analysis before the latest, for "changed since" marks. */
  previous: ProfileVersion | null;
  /** Classification links by column id, the one a user set first. */
  classes: Map<string, ClassificationLink[]>;
  /** Governance columns by upper-case name. */
  columns: Map<string, CatalogColumn>;
  /** The label of a metric attribute (from the catalog definitions). */
  metricLabel: (key: string) => string;
  metricHelp: (key: string) => string | undefined;
  /** A column's SAS label, if it has one. */
  columnLabel: (name: string) => string | undefined;
  /** The classification a column shows (a user's choice, else the column's own), if any. */
  classification: (name: string) => ClassificationLink | undefined;
  /** All classification links of a column (shown one first). */
  classificationLinks: (name: string) => ClassificationLink[];
  /** A column's attributes in the previous analysis. */
  before: (name: string) => Attrs | undefined;
  /** Reads versions, analyses and classifications again. */
  reload: () => void;
}

interface Loaded {
  versions: RecordVersion[];
  analyses: ProfileVersion[];
  classes: Map<string, ClassificationLink[]>;
}

const cache = new Map<string, Promise<Loaded>>();
registerViewCache('tablesCatalogProfileShared', () => cache.clear());

const humanize = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

/** The app's own snapshots as profiles, for analyses the catalog no longer has a version of. */
async function appVersions(key: string): Promise<ProfileVersion[]> {
  const s = historySettings();
  if (!s.enabled) return [];
  const snaps = await readHistory(s.caslib, key).catch(() => []);
  const out = new Map<string, ProfileVersion>();
  for (const x of snaps) {
    if (!x.analysed_at || out.has(x.analysed_at)) continue;
    let cols: Array<[string, number | null, number | null, Record<string, number>?]>;
    try {
      cols = JSON.parse(x.columns);
    } catch {
      cols = [];
    }
    const columns = new Map<string, { name: string; label?: string; attributes: Attrs }>();
    for (const c of cols) if (c[3]) columns.set(String(c[0]).toUpperCase(), { name: String(c[0]), attributes: c[3] });
    out.set(x.analysed_at, {
      analysedAt: x.analysed_at,
      runId: x.run_id || undefined,
      recordedAt: x.snapshot_at,
      table: { completenessPercent: x.completeness, rowCount: x.row_count, columnCount: x.column_count, dataSize: x.data_size, reviewStatus: x.review_status },
      columns,
      source: 'app',
    });
  }
  return [...out.values()];
}

/** The profile in the governance read, as an analysis (the newest). */
function liveAnalysis(g: Governance): ProfileVersion | null {
  const a = g.table?.attributes ?? {};
  if (!a.analysisTimeStamp) return null;
  const columns = new Map<string, { name: string; label?: string; attributes: Attrs }>();
  for (const c of g.columns) columns.set(c.instance.name.toUpperCase(), { name: c.instance.name, label: c.instance.label, attributes: c.instance.attributes ?? {} });
  return {
    analysedAt: str(a.analysisTimeStamp), runId: str(a.runId) || undefined, recordedAt: str(g.table?.modifiedTimeStamp),
    table: a, description: g.table?.description, columns, source: 'catalog',
  };
}

export function useCatalogProfile(table: TableRef, g: Governance | null): CatalogProfile {
  const [labels, setLabels] = useState<Map<string, MetricLabel>>(new Map());
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [round, setRound] = useState(0);

  const tableId = g?.table?.id;
  const analysedAt = str(g?.table?.attributes?.analysisTimeStamp);
  const columnIds = useMemo(() => (g?.columns ?? []).map((c) => c.instance.id), [g]);

  useEffect(() => {
    metricLabels().then(setLabels).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!tableId) {
      setLoaded(null);
      return;
    }
    const key = `${tableKey(table)}|${analysedAt}|${round}`;
    let p = cache.get(key);
    if (!p) {
      p = (async () => {
        const [versions, catalog, app, classes] = await Promise.all([
          recordVersions(tableId, `${analysedAt}|${round}`).catch(() => [] as RecordVersion[]),
          profileVersions(tableId, `${analysedAt}|${round}`).catch(() => [] as ProfileVersion[]),
          appVersions(tableKey(table)),
          columnClassifications(columnIds).catch(() => new Map<string, ClassificationLink[]>()),
        ]);
        const byAt = new Map<string, ProfileVersion>();
        for (const v of [...catalog, ...app]) if (!byAt.has(v.analysedAt)) byAt.set(v.analysedAt, v);
        return { versions, analyses: [...byAt.values()], classes };
      })();
      cache.set(key, p);
      p.catch(() => cache.delete(key));
    }
    let active = true;
    setLoading(true);
    setError(null);
    p.then((l) => active && setLoaded(l))
      .catch((e) => active && setError((e as Error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [table, tableId, analysedAt, columnIds, round]);

  const live = useMemo(() => (g ? liveAnalysis(g) : null), [g]);

  const analyses = useMemo(() => {
    const out = new Map<string, ProfileVersion>();
    if (live) out.set(live.analysedAt, live);
    for (const v of loaded?.analyses ?? []) if (!out.has(v.analysedAt)) out.set(v.analysedAt, v);
    return [...out.values()].sort((x, y) => Date.parse(y.analysedAt) - Date.parse(x.analysedAt));
  }, [live, loaded]);

  const columns = useMemo(() => new Map((g?.columns ?? []).map((c) => [c.instance.name.toUpperCase(), c])), [g]);
  const classes = useMemo(() => loaded?.classes ?? new Map<string, ClassificationLink[]>(), [loaded]);
  const latest = analyses[0] ?? null;
  const previous = analyses[1] ?? null;

  const metricLabel = useCallback((key: string) => labels.get(key)?.label ?? humanize(key), [labels]);
  const metricHelp = useCallback((key: string) => labels.get(key)?.description, [labels]);
  const columnLabel = useCallback(
    (name: string) => {
      const c = columns.get(name.toUpperCase());
      const l = c?.instance.label ?? latest?.columns.get(name.toUpperCase())?.label;
      return l && l.toUpperCase() !== name.toUpperCase() ? l : undefined;
    },
    [columns, latest],
  );
  const classificationLinks = useCallback(
    (name: string) => {
      const c = columns.get(name.toUpperCase());
      const links = c ? classes.get(c.instance.id) ?? [] : [];
      const shown = shownClassification(links, str(c?.instance.attributes?.semanticTypeId));
      return shown ? [shown, ...links.filter((l) => l !== shown)] : links;
    },
    [columns, classes],
  );
  const classification = useCallback(
    (name: string) => {
      const c = columns.get(name.toUpperCase());
      return shownClassification(c ? classes.get(c.instance.id) : undefined, str(c?.instance.attributes?.semanticTypeId));
    },
    [columns, classes],
  );
  const before = useCallback((name: string) => previous?.columns.get(name.toUpperCase())?.attributes, [previous]);

  const reload = useCallback(() => setRound((n) => n + 1), []);
  const versions = loaded?.versions;

  // One object while nothing changes, so the views that take it skip their renders.
  return useMemo(
    () => ({
      loading, error, labels, versions: versions ?? [], analyses, latest, previous, classes, columns,
      metricLabel, metricHelp, columnLabel, classification, classificationLinks, before, reload,
    }),
    [loading, error, labels, versions, analyses, latest, previous, classes, columns, metricLabel, metricHelp, columnLabel, classification, classificationLinks, before, reload],
  );
}

/** A metric value of a column in an analysis (number or null). */
export const metricOf = (a: ProfileVersion | null, column: string, key: string): number | null =>
  num(a?.columns.get(column.toUpperCase())?.attributes[key]);
