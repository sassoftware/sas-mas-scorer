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

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Loading } from '../common';
import type { AnalysisRun } from './useAnalysisRun';
import { AnalysisButton, AnalysisStatus } from './analysisBits';
import type { Governance } from '../../api/tables/catalog';
import { scrollBehavior } from '../../utils/scrollBehavior';
import type { TableRef } from '../../utils/tables/tableKey';
import type { CatalogProfile } from './useCatalogProfile';
import { ClassificationDialog } from './ClassificationDialog';
import type { ProfileCtx } from './profile/context';
import { defaultCompare, versionMarks, versionRows } from './profile/model';
import { useClassChoices } from './profile/bits';
import * as HeaderParts from './profile/Header';
import * as OverviewParts from './profile/Overview';
import { allNames, ColumnsSection as ColumnsSectionView, visibleNames, type ListState } from './profile/Columns';
import * as MatrixParts from './profile/Matrix';
import * as CompareParts from './profile/Compare';
import * as CoverageParts from './profile/Coverage';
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
  /** A new analysis of the table (shared with the Governance view). */
  analysis: AnalysisRun;
  /** Reads governance again (after a classification change). */
  onChanged?: () => void;
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const scrollTo = (id: string) => {
  const el = document.getElementById(id);
  el?.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
  el?.focus({ preventScroll: true });
};

// Each section draws again only when what it shows changes: typing in the
// columns' Find box, or stepping through the column view, leaves the others.
const Header = React.memo(HeaderParts.Header);
const HeaderAlerts = React.memo(HeaderParts.HeaderAlerts);
const Glance = React.memo(OverviewParts.Glance);
const GovernanceCard = React.memo(OverviewParts.GovernanceCard);
const ColumnsSection = React.memo(ColumnsSectionView);
const QualityMatrix = React.memo(MatrixParts.QualityMatrix);
const EveryAnalysis = React.memo(MatrixParts.EveryAnalysis);
const TableTrends = React.memo(CompareParts.TableTrends);
const VersionsTable = React.memo(CompareParts.VersionsTable);
const WhatChanged = React.memo(CompareParts.WhatChanged);
const CoverageSection = React.memo(CoverageParts.CoverageSection);
const PrivacySection = React.memo(CoverageParts.PrivacySection);
const RelatedSection = React.memo(CoverageParts.RelatedSection);

export const ProfilePanel: React.FC<Props> = ({ table, governance: g, loadError, catalog, focusColumn, onFocusHandled, onOpenGovernance, analysis, onChanged }) => {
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
  const compare = useMemo(() => (compareId === null ? null : rows.find((v) => v.id === compareId) ?? defaultCompare(rows, latest)), [compareId, rows, latest]);
  const before = compare?.analysis && compare.analysis !== latest && compare.analysis.analysedAt !== latest?.analysedAt ? compare.analysis : null;
  const chrono = useMemo(() => [...cat.analyses].reverse(), [cat.analyses]);
  const marks = useMemo(() => versionMarks(rows), [rows]);

  // One object while nothing it holds changes, so the memoized sections skip their renders.
  const previous = cat.previous;
  const ctx = useMemo<ProfileCtx | null>(
    () => (g && latest ? { table, cat, g, latest, previous, rows, current, compare, before, chrono, marks, openColumn: setCol, choices } : null),
    [table, cat, g, latest, previous, rows, current, compare, before, chrono, marks, choices],
  );

  const togglePicker = useCallback(() => setPickerOpen((o) => !o), []);
  const onCompare = useCallback((id: string | null) => {
    if (id === '') {
      setCompareId(null);
      return;
    }
    setCompareId(id ?? defaultCompare(rows, latest)?.id ?? null);
    if (id === null) {
      setPickerOpen(true);
      setTimeout(() => scrollTo('tprof-versions'), 0);
    }
  }, [rows, latest]);
  const openSaving = useCallback(() => setSaving(true), []);
  const showChanged = useCallback(() => {
    setList((s) => ({ ...s, filter: 'changed' }));
    scrollTo('tprof-columns');
  }, []);
  const showPrivate = useCallback(() => {
    setList((s) => ({ ...s, filter: 'private' }));
    scrollTo('tprof-columns');
  }, []);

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
    const inCatalog = !!g.table;
    return (
      <div className="tprof tprof--empty">
        <Alert variant="info" title={inCatalog ? 'No profile yet' : 'This table is not in the catalog'}>
          {inCatalog
            ? 'SAS Information Catalog has a record of this table but has not profiled it. An analysis reads the table and writes its profile; the metrics then show here.'
            : 'SAS Information Catalog has no record of it yet. An analysis reads the table, makes the record and writes its profile; the metrics then show here.'}
          {!analysis.canRun && ' Compute tables are analysed in SAS Information Catalog itself.'}
        </Alert>
        <div className="tprof-empty__actions">
          <AnalysisButton run={analysis} variant="primary" />
          <Button size="small" variant="tertiary" onClick={onOpenGovernance}>Open Governance</Button>
        </div>
        <AnalysisStatus run={analysis} />
      </div>
    );
  }

  // Previous and Next in the column view follow the list as found, filtered and sorted.
  const step = col ? visibleNames(ctx, list) : [];
  const stepList = col && step.includes(col) ? step : col ? allNames(ctx) : [];
  const comparing = !!compare;
  const classCol = classFor ? cat.columns.get(classFor.toUpperCase()) : undefined;

  return (
    <div className={`tprof${comparing ? ' tprof--compare' : ''}`}>
      <Header
        ctx={ctx}
        pickerOpen={pickerOpen}
        onTogglePicker={togglePicker}
        onCompare={onCompare}
        analysis={analysis}
        onSave={openSaving}
      />
      <HeaderAlerts ctx={ctx} analysis={analysis} />

      {comparing ? (
        <>
          {pickerOpen && <VersionsTable ctx={ctx} onPick={setCompareId} />}
          <WhatChanged ctx={ctx} onShowChanged={showChanged} />
        </>
      ) : (
        <div className="tprof-row">
          <Glance ctx={ctx} onShowPrivate={showPrivate} />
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
