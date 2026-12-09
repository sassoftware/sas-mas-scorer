// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What SAS Information Catalog holds about a table, and the edits it allows:
 * review status, description, tags, contacts, notes, glossary terms on the
 * table and its columns, column classifications, and a new analysis. Every
 * edit is made as the signed-in user, so the catalog's own permissions
 * decide what goes through; a refusal is shown as it comes back.
 */

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Alert, Button, IconButton, Loading, Modal } from '../common';
import {
  addContact, addNote, addTag, allTags, analysisJob, analysisJobs, assignGlossaryTerm, deleteNote, jobFailed, profileTime,
  removeRelationship, removeTag, reviewLabel, reviewStatuses, runAnalysis, searchGlossary, searchIdentities, setDescription,
  setReviewStatus, tagSize,
  type AnalysisJob, type FullTag, type Governance, type Identity, type NoteRef, type ReviewStatusOption,
} from '../../api/tables/catalog';
import { glossaryTerm, type GlossaryTerm } from '../../api/tables/glossary';
import { byPosition, str } from '../../api/tables/profile';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { formatBytes, formatStat, formatWhen } from './format';
import { CloseIcon } from './tableIcons';
import { HistorySection } from './HistorySection';
import { TermChip } from './GlossaryTerm';
import { ClassificationChip, GovernanceLink, PrivacyBadge, SampleNote } from './catalogBits';
import { ClassificationDialog } from './ClassificationDialog';
import { Combobox, Highlight, rankMatches, type ComboOption, type ComboResult } from './Combobox';
import { ReviewStatusSelect } from './ReviewStatusSelect';
import type { CatalogProfile } from './useCatalogProfile';
import { shownPrivacy } from './profile/model';

const POLL_MS = 5000;
const ANALYSIS_LIMIT_MS = 30 * 60_000;
const RUNS_SHOWN = 5;

// --- Small icons (decorative; the text next to them says the same) ---

const Svg: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg className="tgov__icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {children}
  </svg>
);
const HashIcon = () => <Svg><path d="M6 2 4.5 14M11.5 2 10 14M2.5 5.5h11M2 10.5h11" /></Svg>;
const TermIcon = () => <Svg><path d="M2 2.5h6l6 6-5.5 5.5-6.5-6.5z" /><circle cx="5.5" cy="5.5" r="1" /></Svg>;
const UserIcon = () => <Svg><circle cx="8" cy="5" r="2.75" /><path d="M2.5 14c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5" /></Svg>;
const GroupIcon = () => <Svg><circle cx="5.5" cy="5.5" r="2.25" /><circle cx="11" cy="6" r="1.75" /><path d="M1.5 13.5c.5-2.6 2-3.8 4-3.8s3.5 1.2 4 3.8M10 9.6c2 0 3.6.9 4 3.4" /></Svg>;
const PlusIcon = () => <Svg><path d="M8 3v10M3 8h10" /></Svg>;

/** Moves to a card and puts the focus on its heading. */
const jumpTo = (id: string) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
};

/** A glossary term's parent, by name once read (the glossary keeps only its id). */
const TermParent: React.FC<{ id?: string; prefix?: string }> = ({ id, prefix = 'in ' }) => {
  const [name, setName] = useState('');
  useEffect(() => {
    if (!id) return;
    let active = true;
    glossaryTerm(id)
      .then((p) => active && setName(p.name))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [id]);
  return name ? <>{prefix}{name}</> : null;
};

const Card: React.FC<{ id: string; title: string; count?: number; wide?: boolean; tools?: React.ReactNode; children: React.ReactNode }> = ({
  id, title, count, wide, tools, children,
}) => (
  <section className={`tgov__box${wide ? ' tgov__box--wide' : ''}`} aria-labelledby={id}>
    <div className="tgov__box-head">
      <h3 id={id} tabIndex={-1}>
        {title}
        {count !== undefined && <span className="tgov__count">{count.toLocaleString()}</span>}
      </h3>
      {tools}
    </div>
    {children}
  </section>
);

interface Props {
  table: TableRef;
  governance: Governance | null;
  loadError: string | null;
  /** The shared catalog profile of the table (versions, classifications). */
  catalog: CatalogProfile;
  onChanged: () => void;
  /** Opens a column's view on the Profile tab. */
  onOpenColumn?: (name: string) => void;
}

type Confirm = { title: string; body: string; action: string; run: () => Promise<void> };
type TagPick = { name: string; create?: boolean };

export const GovernancePanel: React.FC<Props> = ({ table, governance: g, loadError, catalog, onChanged, onOpenColumn }) => {
  /** A column name that opens its profile when the Profile tab can show it. */
  const colLink = (name: string, className?: string) =>
    onOpenColumn ? (
      <button type="button" className={`tables-link ${className ?? ''}`} onClick={() => onOpenColumn(name)} title={`Open the profile of ${name}`}>
        {name}
      </button>
    ) : (
      <span className={className} title={name}>{name}</span>
    );
  const formId = useId().replace(/:/g, '');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [termTarget, setTermTarget] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteTarget, setNoteTarget] = useState('');
  const [noteText, setNoteText] = useState('');
  const [descEdit, setDescEdit] = useState(false);
  const [descText, setDescText] = useState('');
  const [tags, setTags] = useState<FullTag[] | null>(null);
  const [glossaryTotal, setGlossaryTotal] = useState<number | null>(null);
  const [analysis, setAnalysis] = useState<null | { started: number; job?: AnalysisJob; error?: string }>(null);
  const [jobs, setJobs] = useState<AnalysisJob[] | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [allRuns, setAllRuns] = useState(false);
  const [statuses, setStatuses] = useState<ReviewStatusOption[] | null>(null);
  const [classFor, setClassFor] = useState<{ id: string; name: string; label?: string } | null>(null);

  const t = g?.table ?? null;
  const a = (t?.attributes ?? {}) as Record<string, unknown>;
  const id = (s: string) => `${formId}-${s}`;

  // Every tag with its member count (for the picker and the chips).
  useEffect(() => {
    if (!t) return;
    let active = true;
    allTags().then((x) => active && setTags(x)).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [t, g]);

  // The review statuses the catalog accepts.
  useEffect(() => {
    let active = true;
    reviewStatuses().then((s) => active && setStatuses(s));
    return () => {
      active = false;
    };
  }, []);

  // How many terms the glossary holds (for the picker's hint).
  useEffect(() => {
    if (!t) return;
    let active = true;
    searchGlossary('', 1).then((r) => active && setGlossaryTotal(r.total)).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [t]);

  // Earlier analysis jobs.
  useEffect(() => {
    let active = true;
    analysisJobs(table.name)
      .then((j) => active && setJobs(j))
      .catch((e) => active && setJobsError((e as Error).message));
    return () => {
      active = false;
    };
  }, [table.name, analysis?.job?.id]);

  const columns = useMemo(
    () => byPosition((g?.columns ?? []).map((c) => ({ name: c.instance.name, attributes: c.instance.attributes, col: c }))),
    [g],
  );

  const assets = useMemo(() => {
    if (!t) return [];
    return [{ id: t.id, label: 'the table' }, ...columns.map((c) => ({ id: c.col.instance.id, label: `column ${c.name}` }))];
  }, [t, columns]);
  const assetLabel = (target: string) => assets.find((s) => s.id === target)?.label ?? 'the table';

  const act = async (label: string, fn: () => Promise<void>, message: string, reload = false) => {
    setBusy(label);
    setError(null);
    setDone('');
    try {
      await fn();
      setDone(message);
      onChanged();
      if (reload) catalog.reload();
      return true;
    } catch (e) {
      setError(`${label} failed: ${(e as Error).message}`);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const startAnalysis = async () => {
    if (table.provider !== 'cas') return;
    setError(null);
    const started = Date.now();
    setAnalysis({ started });
    try {
      const before = await profileTime(table);
      const job = await runAnalysis(table);
      setAnalysis({ started, job });
      for (;;) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const j = await analysisJob(job.id).catch(() => job);
        setAnalysis({ started, job: j });
        if (jobFailed(j.status)) throw new Error(`the analysis job ended with status ${j.status}`);
        const now = await profileTime(table);
        if (now !== null && (before === null || now > before)) break;
        if (Date.now() - started > ANALYSIS_LIMIT_MS) throw new Error('no new profile after 30 minutes; check the job in SAS Information Catalog');
      }
      setAnalysis(null);
      setDone('The analysis finished; the profile is the new one.');
      onChanged();
      catalog.reload();
    } catch (e) {
      setAnalysis((x) => x && { ...x, error: (e as Error).message });
    }
  };

  const removeTagAsk = async (tagId: string, name: string) => {
    const size = await tagSize(tagId).catch(() => 0);
    const run = () => removeTag(t!.id, tagId);
    if (size <= 1) {
      setConfirm({
        title: `Remove the tag ${name}?`,
        body: `This table is the only one with the tag ${name}. The catalog deletes a tag when its last table is removed, so the tag will be gone.`,
        action: 'Remove and delete the tag',
        run: () => act('Removing the tag', run, `Removed the tag ${name}; the catalog deleted it.`).then(() => undefined),
      });
    } else {
      void act('Removing the tag', run, `Removed the tag ${name}.`);
    }
  };

  const deleteNoteAsk = (n: NoteRef, where: string) =>
    setConfirm({
      title: 'Delete this note?',
      body: `The note on ${where} is deleted from the catalog for everyone. It cannot be undone.`,
      action: 'Delete the note',
      run: () => act('Deleting the note', () => deleteNote(n), 'Deleted the note.').then(() => undefined),
    });

  // --- Pickers ---

  const memberCount = (x: FullTag) => x.members?.resources?.length;

  const searchTags = useCallback(
    (text: string): ComboResult<TagPick> => {
      const have = new Set((g?.tags ?? []).map((x) => x.id));
      const q = text.trim();
      const ranked = rankMatches((tags ?? []).filter((x) => !have.has(x.id)), q, (x) => x.name);
      const options: ComboOption<TagPick>[] = ranked.slice(0, 50).map((x) => {
        const n = memberCount(x);
        return {
          key: x.id,
          value: { name: x.name },
          label: `${x.name}${n !== undefined ? `, ${n} ${n === 1 ? 'table' : 'tables'}` : ''}`,
          icon: <HashIcon />,
          main: <Highlight text={x.name} q={q} />,
          sub: n !== undefined ? `${n.toLocaleString()} ${n === 1 ? 'table' : 'tables'}` : 'tables: not reported',
        };
      });
      const exists = (tags ?? []).some((x) => x.name.toLowerCase() === q.toLowerCase());
      if (q && !exists) {
        options.unshift({ key: '__create', value: { name: q, create: true }, label: `Create tag ${q}`, icon: <PlusIcon />, main: <>Create tag &ldquo;{q}&rdquo;</>, sub: 'a new tag', create: true });
      }
      return { options, total: ranked.length };
    },
    [tags, g],
  );

  const searchTermOptions = useCallback(async (text: string): Promise<ComboResult<GlossaryTerm>> => {
    const q = text.trim();
    const r = await searchGlossary(q, 50);
    return {
      total: r.total,
      // The glossary matched them all (kept); names that start with the text come first.
      options: rankMatches(r.items, q, (x) => x.name, () => q).map((x) => ({
        key: x.id,
        value: x,
        label: [x.name, x.termTypeLabel, x.status].filter(Boolean).join(', '),
        icon: <TermIcon />,
        main: <Highlight text={x.name} q={q} />,
        sub: (
          <>
            {[x.termTypeLabel, x.status].filter(Boolean).join(' · ')}
            {x.parentId && <> · <TermParent id={x.parentId} /></>}
          </>
        ),
      })),
    };
  }, []);

  const searchContacts = useCallback(
    async (text: string): Promise<ComboResult<Identity>> => {
      const q = text.trim();
      if (!q) return { options: [], total: 0 };
      const have = new Set((g?.contacts ?? []).map((c) => c.name.toLowerCase()));
      const list = (await searchIdentities(q)).filter((x) => !have.has(x.id.toLowerCase()));
      return {
        total: list.length,
        options: list.map((x) => ({
          key: `${x.kind}:${x.id}`,
          value: x,
          label: `${x.name}, ${x.kind}`,
          icon: x.kind === 'group' ? <GroupIcon /> : <UserIcon />,
          main: <Highlight text={x.name} q={q} />,
          sub: x.kind === 'group' ? 'group' : <>user · <Highlight text={x.id} q={q} /></>,
        })),
      };
    },
    [g],
  );

  const termCard = (x: GlossaryTerm) => (
    <>
      <strong className="tgov__card-title">{x.name}</strong>
      <span className="tgov__card-meta">
        {[x.termTypeLabel, x.status].filter(Boolean).join(' · ')}
        {x.parentId && <> · <TermParent id={x.parentId} prefix="parent: " /></>}
      </span>
      <p className="tgov__card-def">{x.definition || 'No definition.'}</p>
      {x.assetCount !== undefined && <span className="tgov__card-meta">Used on {x.assetCount.toLocaleString()} {x.assetCount === 1 ? 'asset' : 'assets'}</span>}
    </>
  );

  // --- Review status: did the last analysis reset it? ---

  const review = String(a.reviewStatus ?? 'none') || 'none';
  const reviewNote = useMemo(() => {
    const vs = catalog.versions;
    for (let i = 0; i < vs.length - 1; i++) {
      const v = vs[i];
      const p = vs[i + 1];
      const now = v.reviewStatus || 'none';
      const was = p.reviewStatus || 'none';
      if (now === was) continue;
      const byAnalysis = v.kind === 'analysis' || (p.kind === 'analysis' && v.analysedAt === p.analysedAt && v.kind !== 'edit');
      if (!byAnalysis || now !== review) return '';
      return `Changed from ${reviewLabel(was)} to ${reviewLabel(now)} ${v.kind === 'analysis' ? 'by' : 'right after'} the analysis of ${formatWhen(v.analysedAt)} (record version of ${formatWhen(v.recordedAt)}).`;
    }
    return '';
  }, [catalog.versions, review]);

  if (loadError) return <Alert variant="error">The catalog could not be read: {loadError}</Alert>;
  if (!g) return <Loading message="Reading the catalog…" />;

  const runButton = (
    <Button
      size="small"
      variant="secondary"
      onClick={() => void startAnalysis()}
      loading={!!analysis && !analysis.error}
      disabled={table.provider !== 'cas' || (!!analysis && !analysis.error)}
      title={table.provider !== 'cas' ? 'Run the analysis of a compute table in SAS Information Catalog' : undefined}
    >
      {analysis && !analysis.error ? 'Analysis running…' : t ? 'Run a new analysis' : 'Run an analysis'}
    </Button>
  );

  const analysisLine = analysis && (
    <div className="tgov__analysis" role="status" aria-live="polite">
      {analysis.error ? (
        <Alert variant="error">The analysis did not finish: {analysis.error}</Alert>
      ) : (
        <p>
          Analysis running for {Math.round((Date.now() - analysis.started) / 1000)} s{analysis.job?.status ? ` (${analysis.job.status})` : ''}. It
          usually takes a few minutes; you can keep working.
        </p>
      )}
    </div>
  );

  if (!t) {
    return (
      <div className="tgov">
        <Alert variant="info" title="This table is not in the catalog">
          SAS Information Catalog has no record of it yet. An analysis profiles it and makes the record, so terms, tags,
          contacts and notes can be added.
        </Alert>
        <div className="tgov__row">{runButton}</div>
        {analysisLine}
      </div>
    );
  }

  const completeness = Number(a.completenessPercent);
  const termCount = g.tableTerms.length + g.columns.reduce((n, c) => n + c.terms.length, 0);
  const noteCount = g.tableNotes.length + g.columns.reduce((n, c) => n + c.notes.length, 0);
  const important = String(a.mostImportantFields ?? '').split(/[,;]\s*/).map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const attrRows = Object.entries(a).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object').sort(([x], [y]) => x.localeCompare(y));
  const columnTerms = columns.filter((c) => c.col.terms.length > 0);
  const notes = [
    ...g.tableNotes.map((n) => ({ n, col: '' })),
    ...columns.flatMap((c) => c.col.notes.map((n) => ({ n, col: c.name }))),
  ];
  const tagInfo = new Map((tags ?? []).map((x) => [x.id, memberCount(x)]));
  const runs = jobs ? (allRuns ? jobs : jobs.slice(0, RUNS_SHOWN)) : [];

  const pill = (target: string, label: string, value: React.ReactNode) => (
    <li>
      <button type="button" className="tgov__pill" onClick={() => jumpTo(id(target))}>
        <span className="tgov__pill-label">{label}</span>
        <span className="tgov__pill-value">{value}</span>
      </button>
    </li>
  );

  const termTo = termTarget || t.id;
  const noteTo = noteTarget || t.id;
  const assetSelect = (selId: string, value: string, onChange: (v: string) => void, label: string) => (
    <span className="tgov__field">
      <label htmlFor={selId}>{label}</label>
      <select id={selId} className="sas-input" value={value} onChange={(e) => onChange(e.target.value)}>
        {assets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
      </select>
    </span>
  );

  return (
    <div className="tgov tgov--compact">
      {/* Header: review status, figures that jump to their card, the analysis. */}
      <section className="tgov__head" aria-labelledby={id('h')}>
        <div className="tgov__head-top">
          <div>
            <h2 id={id('h')} className="tgov__title">Governance</h2>
            <p className="tgov__sub">What SAS Information Catalog holds about the table. Changes are made as you, with your catalog permissions.</p>
          </div>
          <div className="tgov__head-tools">
            {runButton}
            <GovernanceLink instanceId={t.id} title="Opens the table in SAS Data Governance in a new window" />
          </div>
        </div>
        <div className="tgov__head-row">
          <ReviewStatusSelect
            value={review}
            options={statuses}
            disabled={!!busy}
            onChange={(v) => void act('Setting the review status', () => setReviewStatus(t.id, v), `Review status set to ${reviewLabel(v)}.`, true)}
          />
          <ul className="tgov__pills" aria-label="Summary">
            {pill('about', 'Profiled', a.analysisTimeStamp ? formatWhen(String(a.analysisTimeStamp)) : 'not yet')}
            {Number.isFinite(completeness) && pill('about', 'Complete', `${formatStat(completeness)}%`)}
            {pill('terms', 'Terms', termCount.toLocaleString())}
            {pill('tags', 'Tags', g.tags.length.toLocaleString())}
            {pill('contacts', 'Contacts', g.contacts.length.toLocaleString())}
            {pill('notes', 'Notes', noteCount.toLocaleString())}
          </ul>
        </div>
        {reviewNote && (
          <p className="tgov__info">
            <span aria-hidden="true">ⓘ </span>
            {reviewNote}
          </p>
        )}
        {g.stale && (
          <Alert variant="warning">The table changed after its last profile, so the profile may not match the data. Run a new analysis to refresh it.</Alert>
        )}
        {g.fromOtherContext && (
          <p className="tstats__muted">This catalog record was made in the compute context {g.fromOtherContext}; it describes the same library and table.</p>
        )}
        {analysisLine}
        {error && <Alert variant="error">{error}</Alert>}
        <p className="sr-only" role="status" aria-live="polite">{busy ? `${busy}…` : done}</p>
        {done && !busy && <p className="tview__status">{done}</p>}
      </section>

      <div className="tgov__cols">
        <div className="tgov__stack">
          {/* Description */}
          <Card
            id={id('desc')}
            title="Description"
            tools={!descEdit && (
              <button type="button" className="tables-link" disabled={!!busy} onClick={() => { setDescText(t.description ?? ''); setDescEdit(true); }}>
                <span aria-hidden="true">✎ </span>Edit<span className="sr-only"> the description</span>
              </button>
            )}
          >
            {descEdit ? (
              <form
                className="tgov__inline"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (descText.trim() === (t.description ?? '').trim()) {
                    setDescEdit(false);
                    return;
                  }
                  void act('Saving the description', () => setDescription(t.id, descText), 'Saved the description.', true).then((ok) => ok && setDescEdit(false));
                }}
              >
                <label htmlFor={id('desc-text')} className="sr-only">Description</label>
                <textarea
                  id={id('desc-text')}
                  className="sas-input tgov__grow"
                  rows={2}
                  value={descText}
                  autoFocus
                  onChange={(e) => setDescText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setDescEdit(false);
                    }
                  }}
                />
                <Button type="submit" size="small" disabled={!!busy}>Save</Button>
                <Button type="button" size="small" variant="tertiary" onClick={() => setDescEdit(false)}>Cancel</Button>
              </form>
            ) : (
              <p className={t.description ? 'tgov__desc-text' : 'tgov__empty'}>{t.description || 'No description.'}</p>
            )}
            <p className="tgov__note">Kept in every record version, so the Profile tab can compare it.</p>
          </Card>

          {/* Tags */}
          <Card id={id('tags')} title="Tags" count={g.tags.length}>
            {g.tags.length === 0 ? (
              <p className="tgov__empty">No tag.</p>
            ) : (
              <ul className="tgov__chiprow" aria-label="Tags">
                {g.tags.map((x) => {
                  const n = tagInfo.get(x.id);
                  return (
                    <li key={x.id} className="tables-chip tgov__chip" title={n !== undefined ? `On ${n} ${n === 1 ? 'table' : 'tables'}` : undefined}>
                      <HashIcon />
                      {x.name}
                      {n !== undefined && <span className="tgov__chip-n"><span className="sr-only">, on </span>{n}<span className="sr-only"> {n === 1 ? 'table' : 'tables'}</span></span>}
                      <IconButton size="small" aria-label={`Remove the tag ${x.name}`} disabled={!!busy} onClick={() => void removeTagAsk(x.id, x.name)}>
                        <CloseIcon />
                      </IconButton>
                    </li>
                  );
                })}
              </ul>
            )}
            <Combobox<TagPick>
              label="Add a tag"
              hideLabel
              placeholder={`Find or create a tag${tags ? ` (${tags.length.toLocaleString()} exist)` : ''}`}
              noun={['tag', 'tags']}
              search={searchTags}
              disabled={!!busy}
              onPick={(v) => act('Adding the tag', () => addTag(t.id, v.name), v.create ? `Created the tag ${v.name} and added it.` : `Added the tag ${v.name}.`)}
            />
            <p className="tgov__note">The number on a tag is how many tables have it.</p>
          </Card>

          {/* Contacts */}
          <Card id={id('contacts')} title="Contacts" count={g.contacts.length}>
            {g.contacts.length === 0 ? (
              <p className="tgov__empty">No contact.</p>
            ) : (
              <ul className="tgov__chiprow" aria-label="Contacts">
                {g.contacts.map((x) => (
                  <li key={x.relId} className="tables-chip tgov__chip" title={x.addedBy ? `Added by ${x.addedBy}${x.addedAt ? `, ${formatWhen(x.addedAt)}` : ''}` : undefined}>
                    {x.principalType === 'group' ? <GroupIcon /> : <UserIcon />}
                    {x.name}
                    <span className="sr-only">, {x.principalType === 'group' ? 'group' : 'user'}</span>
                    <IconButton size="small" aria-label={`Remove the contact ${x.name}`} disabled={!!busy}
                      onClick={() => void act('Removing the contact', () => removeRelationship(x.relId), `Removed the contact ${x.name}.`)}>
                      <CloseIcon />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
            <Combobox<Identity>
              label="Add a contact"
              hideLabel
              placeholder="Find a user or group"
              noun={['user or group', 'users and groups']}
              prompt="Type a name or user ID."
              search={searchContacts}
              disabled={!!busy}
              onPick={(x) => act('Adding the contact', () => addContact(t.id, x), `Added ${x.name} as a contact.`)}
            />
          </Card>

          {/* Notes */}
          <Card id={id('notes')} title="Notes" count={noteCount}>
            {notes.length > 0 && (
              <ul className="tgov__notelist">
                {notes.map(({ n, col }) => {
                  const where = col ? `column ${col}` : 'the table';
                  return (
                    <li key={n.relId}>
                      {col ? colLink(col, 'tgov__note-on') : <span className="tgov__note-on">Table</span>}
                      <span className="tgov__note-body">{n.contents}</span>
                      <span className="tgov__note-by">{n.createdBy}{n.createdAt ? `, ${formatWhen(n.createdAt)}` : ''}</span>
                      <IconButton size="small" variant="danger" aria-label={`Delete the note on ${where}`} disabled={!!busy} onClick={() => deleteNoteAsk(n, where)}>
                        <CloseIcon />
                      </IconButton>
                    </li>
                  );
                })}
              </ul>
            )}
            {noteOpen ? (
              <form
                className="tgov__inline tgov__inline--wrap"
                onSubmit={(e) => {
                  e.preventDefault();
                  const text = noteText.trim();
                  if (!text) return;
                  void act('Adding the note', () => addNote(noteTo, text), `Added a note to ${assetLabel(noteTo)}.`).then((ok) => {
                    if (ok) {
                      setNoteText('');
                      setNoteOpen(false);
                    }
                  });
                }}
              >
                {assetSelect(id('nt'), noteTo, setNoteTarget, 'On')}
                <span className="tgov__field tgov__grow">
                  <label htmlFor={id('ntext')}>Note</label>
                  <textarea
                    id={id('ntext')}
                    className="sas-input"
                    rows={2}
                    autoFocus
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder="What should the next person know?"
                  />
                </span>
                <span className="tgov__inline-actions">
                  <Button type="submit" size="small" disabled={!noteText.trim() || !!busy}>Add</Button>
                  <Button type="button" size="small" variant="tertiary" onClick={() => setNoteOpen(false)}>Cancel</Button>
                </span>
              </form>
            ) : (
              <p className="tgov__empty">
                {notes.length === 0 && 'No notes. '}
                <button type="button" className="tables-link tgov__linkbtn" disabled={!!busy} onClick={() => setNoteOpen(true)}>Add a note</button>
              </p>
            )}
          </Card>
        </div>

        <div className="tgov__stack">
          {/* About the profile */}
          <Card id={id('about')} title="About the profile">
            <dl className="tgov__facts">
              {a.rowCount !== undefined && <div><dt>Rows</dt><dd>{formatStat(Number(a.rowCount))}</dd></div>}
              {a.columnCount !== undefined && <div><dt>Columns</dt><dd>{formatStat(Number(a.columnCount))}</dd></div>}
              {a.dataSize !== undefined && <div><dt>Size</dt><dd>{formatBytes(Number(a.dataSize))}</dd></div>}
              {a.dateModified !== undefined && <div><dt>Data changed</dt><dd>{formatWhen(String(a.dateModified))}</dd></div>}
              <div><dt>Profiled</dt><dd>{a.analysisTimeStamp ? formatWhen(String(a.analysisTimeStamp)) : 'not yet'}</dd></div>
              {t.createdBy && <div><dt>In the catalog since</dt><dd>{formatWhen(t.creationTimeStamp)} by {t.createdBy}</dd></div>}
              {important.length > 0 && <div><dt>Most important columns</dt><dd>{important.join(', ')}</dd></div>}
            </dl>
            <details className="tgov__more">
              <summary>All catalog attributes ({attrRows.length})</summary>
              <dl className="tgov__facts tgov__facts--attrs">
                {attrRows.map(([k, v]) => (
                  <div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>
                ))}
              </dl>
            </details>
          </Card>

          {/* Analysis runs */}
          <Card id={id('runs')} title="Analysis runs" count={jobs?.length}>
            {jobsError && <p className="tgov__error">{jobsError}</p>}
            {!jobs && !jobsError && <Loading size="small" />}
            {jobs && jobs.length === 0 && <p className="tgov__empty">No analysis job found.</p>}
            {jobs && jobs.length > 0 && (
              <table className="tgov__table">
                <caption className="sr-only">Analysis jobs</caption>
                <thead>
                  <tr><th scope="col">Started</th><th scope="col">By</th><th scope="col">Status</th></tr>
                </thead>
                <tbody>
                  {runs.map((j) => (
                    <tr key={j.id}>
                      <th scope="row">{formatWhen(j.creationTimeStamp)}</th>
                      <td>{j.createdBy}</td>
                      <td>{j.status ? j.status : <span className="tstats__muted">not reported</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {jobs && jobs.length > RUNS_SHOWN && (
              <button type="button" className="tables-link tgov__linkbtn" aria-expanded={allRuns} onClick={() => setAllRuns((x) => !x)}>
                {allRuns ? 'Show fewer' : `Show all ${jobs.length}`}
              </button>
            )}
            <p className="tgov__note">The catalog names its jobs by table name only, so these are the jobs for any table named {table.name}.</p>
          </Card>

          {/* History */}
          <Card id={id('hist')} title="Record history">
            <HistorySection tableKey={tableKey(table)} governance={g} />
          </Card>
        </div>

        {/* Glossary terms */}
        <Card id={id('terms')} title="Glossary terms" count={termCount} wide>
          <div className="tgov__lines">
            <div className="tgov__line">
              <span className="tgov__line-k">Table</span>
              {g.tableTerms.length === 0 ? (
                <span className="tgov__empty">none</span>
              ) : (
                <ul className="tgov__chiprow" aria-label="Terms of the table">
                  {g.tableTerms.map((x) => (
                    <TermChip
                      key={x.relId}
                      as="li"
                      term={x}
                      disabled={!!busy}
                      removeLabel={`Remove the term ${x.name} from the table`}
                      onRemove={() => void act('Removing the term', () => removeRelationship(x.relId), `Removed the term ${x.name}.`)}
                    />
                  ))}
                </ul>
              )}
            </div>
            {columnTerms.map((c) => (
              <div key={c.col.instance.id} className="tgov__line">
                {colLink(c.name, 'tgov__line-k')}
                <ul className="tgov__chiprow" aria-label={`Terms of column ${c.name}`}>
                  {c.col.terms.map((x) => (
                    <TermChip
                      key={x.relId}
                      as="li"
                      term={x}
                      disabled={!!busy}
                      removeLabel={`Remove the term ${x.name} from ${c.name}`}
                      onRemove={() => void act('Removing the term', () => removeRelationship(x.relId), `Removed the term ${x.name} from ${c.name}.`)}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="tgov__inline tgov__inline--wrap tgov__assign">
            {assetSelect(id('tt'), termTo, setTermTarget, 'Assign to')}
            <Combobox<GlossaryTerm>
              className="tgov__grow"
              label="Glossary term"
              placeholder={`Find a term${glossaryTotal !== null ? ` (${glossaryTotal.toLocaleString()} in the glossary)` : ''}`}
              noun={['term', 'terms']}
              search={searchTermOptions}
              showAllOnFocus={false}
              disabled={!!busy}
              card={termCard}
              onPick={(x) => {
                const on = termTo === t.id ? g.tableTerms : g.columns.find((c) => c.instance.id === termTo)?.terms ?? [];
                if (on.some((r) => r.name === x.name)) {
                  setError(null);
                  setDone(`${x.name} is already assigned to ${assetLabel(termTo)}.`);
                  return;
                }
                return act('Assigning the term', () => assignGlossaryTerm(x, termTo), `Assigned ${x.name} to ${assetLabel(termTo)}.`);
              }}
            />
          </div>
          <p className="tgov__note">Point at a term for a summary; select it for everything about it.</p>
        </Card>

        {/* Column classifications */}
        <Card id={id('cls')} title="Column classifications" wide>
          <p className="tgov__note">
            The classification each column shows, and its privacy. One set by a user wins over the suggestions and stays after a new
            analysis. <SampleNote />
          </p>
          {catalog.loading && catalog.classes.size === 0 && <Loading size="small" message="Reading the classifications…" />}
          <div className="tgov__cls-scroll">
            <table className="tgov__table tgov__table--cls">
              <caption className="sr-only">Column classifications</caption>
              <thead>
                <tr>
                  <th scope="col">Column</th>
                  <th scope="col">Label</th>
                  <th scope="col">Classification</th>
                  <th scope="col">Privacy</th>
                  <th scope="col"><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {columns.map((c) => {
                  const link = catalog.classification(c.name);
                  const privacy = shownPrivacy(catalog, c.name, c.attributes);
                  return (
                    <tr key={c.col.instance.id}>
                      <th scope="row">{colLink(c.name)}</th>
                      <td>{catalog.columnLabel(c.name) ?? ''}</td>
                      <td>{link || str(c.attributes?.semanticTypeId) ? <ClassificationChip link={link} fallbackId={link ? undefined : str(c.attributes?.semanticTypeId)} /> : <span className="tstats__muted">none</span>}</td>
                      <td><PrivacyBadge value={privacy} showNone /></td>
                      <td className="tgov__cls-act">
                        <button
                          type="button"
                          className="tables-link"
                          disabled={!!busy}
                          aria-label={`Change the classification of ${c.name}`}
                          onClick={() => setClassFor({ id: c.col.instance.id, name: c.name, label: catalog.columnLabel(c.name) })}
                        >
                          Change…
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {classFor && (
        <ClassificationDialog
          column={classFor}
          links={catalog.classificationLinks(classFor.name)}
          onClose={() => setClassFor(null)}
          onSaved={() => {
            setError(null);
            setDone(`Saved the classification of ${classFor.name}.`);
            catalog.reload();
          }}
        />
      )}

      {confirm && (
        <Modal
          title={confirm.title}
          onClose={() => setConfirm(null)}
          size="small"
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
              <Button variant="danger" onClick={() => { const c = confirm; setConfirm(null); void c.run(); }}>{confirm.action}</Button>
            </>
          }
        >
          <p>{confirm.body}</p>
        </Modal>
      )}
    </div>
  );
};

export default GovernancePanel;
