// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The profile SAS Information Catalog keeps for a table, as the catalog wrote
 * it. By default it shows the latest analysis (and whether the table changed
 * since), with small marks for what moved since the analysis before;
 * comparing with an earlier version of the record is opt-in. Nothing here is
 * computed from the data: every number is the catalog's own, and what is
 * derived (areas covered, governance added since a version) says so.
 *
 * The parts live in ./profile/: the header, the table at a glance and
 * governance, the columns (cards or table), column quality, compare mode,
 * coverage, classification and privacy, related columns, the column view and
 * the "save history" dialog. They share one ProfileCtx.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Loading } from '../common';
import type { Governance } from '../../api/tables/catalog';
import type { TableRef } from '../../utils/tables/tableKey';
import type { CatalogProfile } from './useCatalogProfile';
import { ClassificationDialog } from './ClassificationDialog';
import type { ProfileCtx } from './profile/context';
import { defaultCompare, versionMarks, versionRows } from './profile/model';
import { useClassChoices } from './profile/bits';
import { Header, HeaderAlerts } from './profile/Header';
import { Glance, GovernanceCard } from './profile/Overview';
import { allNames, ColumnsSection, visibleNames, type ListState } from './profile/Columns';
import { EveryAnalysis, QualityMatrix } from './profile/Matrix';
import { TableTrends, VersionsTable, WhatChanged } from './profile/Compare';
import { CoverageSection, PrivacySection, RelatedSection } from './profile/Coverage';
import { ColumnView } from './profile/ColumnView';
import { SaveHistory } from './profile/SaveHistory';

interface Props {
  table: TableRef;
  governance: Governance | null;
  loadError: string | null;
  /** The shared catalog profile of the table (TableView reads it once). */
  catalog: CatalogProfile;
  /** Opens this column's view (from the Columns tab), then calls onFocusHandled. */
  focusColumn?: string | null;
  onFocusHandled?: () => void;
  /** Opens the Governance view. */
  onOpenGovernance: () => void;
  /** Starts a new analysis; when left out, Run a new analysis opens the Governance view, where it is started. */
  onRunAnalysis?: () => void;
  /** Reads governance again (after a classification change). */
  onChanged?: () => void;
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const scrollTo = (id: string) => {
  const el = document.getElementById(id);
  el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  el?.focus({ preventScroll: true });
};

export const ProfilePanel: React.FC<Props> = ({ table, governance: g, loadError, catalog, focusColumn, onFocusHandled, onOpenGovernance, onRunAnalysis, onChanged }) => {
  // Compare mode: null = off; '' while choosing = the default version.
  const [compareId, setCompareId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(true);
  const [list, setList] = useState<ListState>({ find: '', filter: 'all', sort: 'position', view: 'cards' });
  const [col, setCol] = useState<string | null>(null);
  const [classFor, setClassFor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const choices = useClassChoices();
  // Catalog labels start in lower case ("blanks"); shown as headings they start with a capital.
  const cat = useMemo<CatalogProfile>(() => ({ ...catalog, metricLabel: (k: string) => cap(catalog.metricLabel(k)) }), [catalog]);

  const rows = useMemo(() => versionRows(cat.versions, cat.analyses), [cat.versions, cat.analyses]);
  const latest = cat.latest;
  const current = rows[0] ?? null;
  const compare = compareId === null ? null : rows.find((v) => v.id === compareId) ?? defaultCompare(rows, latest);
  const before = compare?.analysis && compare.analysis !== latest && compare.analysis.analysedAt !== latest?.analysedAt ? compare.analysis : null;
  const chrono = useMemo(() => [...cat.analyses].reverse(), [cat.analyses]);
  const marks = useMemo(() => versionMarks(rows), [rows]);

  const ctx: ProfileCtx | null =
    g && latest
      ? { table, cat, g, latest, previous: cat.previous, rows, current, compare, before, chrono, marks, openColumn: setCol, choices }
      : null;

  // A column asked for from elsewhere (the Columns tab).
  useEffect(() => {
    if (!focusColumn || !ctx) return;
    setCol(focusColumn);
    onFocusHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusColumn, !!ctx]);

  if (loadError) return <Alert variant="error">The catalog could not be read: {loadError}</Alert>;
  if (!g) return <Loading message="Reading the catalog…" />;
  if (!g.table || !ctx) {
    return (
      <div className="tprof">
        <Alert variant="info" title={g.table ? 'No profile yet' : 'This table is not in the catalog'}>
          SAS Information Catalog profiles a table when it is analysed. Run an analysis on the Governance view; its metrics then show here.
        </Alert>
        <div>
          <Button size="small" onClick={onRunAnalysis ?? onOpenGovernance}>{onRunAnalysis ? 'Run an analysis' : 'Open Governance'}</Button>
        </div>
      </div>
    );
  }

  const run = onRunAnalysis ?? onOpenGovernance;
  const step = visibleNames(ctx, list);
  const stepList = col && step.includes(col) ? step : allNames(ctx);
  const comparing = !!compare;
  const classCol = classFor ? cat.columns.get(classFor.toUpperCase()) : undefined;

  return (
    <div className={`tprof${comparing ? ' tprof--compare' : ''}`}>
      <Header
        ctx={ctx}
        pickerOpen={pickerOpen}
        onTogglePicker={() => setPickerOpen((o) => !o)}
        onCompare={(id) => {
          if (id === '') {
            setCompareId(null);
            return;
          }
          setCompareId(id ?? defaultCompare(rows, latest)?.id ?? null);
          if (id === null) {
            setPickerOpen(true);
            setTimeout(() => scrollTo('tprof-versions'), 0);
          }
        }}
        onRun={run}
        onSave={() => setSaving(true)}
      />
      <HeaderAlerts ctx={ctx} onRun={run} />

      {comparing ? (
        <>
          {pickerOpen && <VersionsTable ctx={ctx} onPick={setCompareId} />}
          <WhatChanged
            ctx={ctx}
            onShowChanged={() => {
              setList((s) => ({ ...s, filter: 'changed' }));
              scrollTo('tprof-columns');
            }}
          />
        </>
      ) : (
        <div className="tprof-row">
          <Glance
            ctx={ctx}
            onShowPrivate={() => {
              setList((s) => ({ ...s, filter: 'private' }));
              scrollTo('tprof-columns');
            }}
          />
          <GovernanceCard ctx={ctx} onOpenGovernance={onOpenGovernance} />
        </div>
      )}

      <ColumnsSection ctx={ctx} state={list} onState={setList} />
      <QualityMatrix ctx={ctx} />
      {comparing && chrono.length > 1 && <EveryAnalysis ctx={ctx} />}
      {comparing && <TableTrends ctx={ctx} />}
      <CoverageSection ctx={ctx} />
      <PrivacySection ctx={ctx} />
      <RelatedSection ctx={ctx} />

      {col && (
        <ColumnView
          key="colview"
          ctx={ctx}
          name={col}
          list={stepList}
          onStep={setCol}
          onClose={() => setCol(null)}
          onChangeClassification={setClassFor}
        />
      )}
      {classFor && classCol && (
        <ClassificationDialog
          column={{ id: classCol.instance.id, name: classCol.instance.name, label: cat.columnLabel(classFor) }}
          links={cat.classificationLinks(classFor)}
          onClose={() => setClassFor(null)}
          onSaved={() => {
            cat.reload();
            onChanged?.();
          }}
        />
      )}
      {saving && <SaveHistory ctx={ctx} onClose={() => setSaving(false)} />}
    </div>
  );
};

export default ProfilePanel;
