// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What SAS Information Catalog holds about a table, and the edits it allows:
 * glossary terms on the table and its columns, tags, contacts, notes, review
 * status, and a new analysis. Every edit is made as the signed-in user, so
 * the catalog's own permissions decide what goes through; a refusal is shown
 * as it comes back.
 */

import React, { useEffect, useId, useMemo, useState } from 'react';
import { Alert, Button, IconButton, Loading, Modal } from '../common';
import {
  addContact, addNote, addTag, allTags, analysisJob, analysisJobs, assignTerm, deleteNote, jobFailed, profileTime,
  removeRelationship, removeTag, reviewLabel, reviewStatuses, runAnalysis, searchIdentities, searchTerms, setReviewStatus, tagSize,
  type AnalysisJob, type CatalogInstance, type Governance, type Identity, type NoteRef, type ReviewStatusOption,
} from '../../api/tables/catalog';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { formatBytes, formatStat, formatWhen } from './format';
import { CloseIcon } from './tableIcons';
import { HistorySection } from './HistorySection';
import { TermChip } from './GlossaryTerm';

/** A mark per review status, so the status never rests on color alone. */
const REVIEW_MARK: Record<string, string> = { approved: '✓', review: '?', flagged: '⚑', warning: '!', other: '•' };

const ReviewChip: React.FC<{ value: string }> = ({ value }) => (
  <span className={`tables-chip tgov__review tgov__review--${/^[a-z]+$/.test(value) ? value : 'other'}`}>
    {REVIEW_MARK[value] && <span aria-hidden="true">{REVIEW_MARK[value]} </span>}
    {reviewLabel(value)}
  </span>
);

/** Moves to a card of the panel and puts the focus on its heading. */
const jumpTo = (id: string) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
};

const POLL_MS = 5000;
const ANALYSIS_LIMIT_MS = 30 * 60_000;

/** A search box whose results are buttons; Enter on a result picks it. */
function Picker<T>({ label, placeholder, search, render, onPick, disabled }: {
  label: string;
  placeholder: string;
  search: (text: string) => Promise<T[]>;
  render: (item: T) => React.ReactNode;
  onPick: (item: T) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) {
      setItems(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      search(q)
        .then((r) => active && setItems(r))
        .catch((e) => active && setError((e as Error).message));
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [text, search]);

  return (
    <div className="tgov__picker">
      <label htmlFor={id} className="sr-only">{label}</label>
      <input
        id={id}
        type="search"
        className="sas-input"
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        disabled={disabled}
        aria-describedby={`${id}-n`}
      />
      <span id={`${id}-n`} className="sr-only" aria-live="polite">
        {items ? `${items.length} found` : ''}
      </span>
      {error && <p className="tgov__error">{error}</p>}
      {items && (
        <ul className="tgov__results">
          {items.length === 0 && <li className="tstats__muted">Nothing found.</li>}
          {items.map((it, i) => (
            <li key={i}>
              <button
                type="button"
                onClick={() => {
                  onPick(it);
                  setText('');
                  setItems(null);
                }}
              >
                {render(it)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Props {
  table: TableRef;
  governance: Governance | null;
  loadError: string | null;
  onChanged: () => void;
}

type Confirm = { title: string; body: string; action: string; run: () => Promise<void> };

export const GovernancePanel: React.FC<Props> = ({ table, governance: g, loadError, onChanged }) => {
  const formId = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [termTarget, setTermTarget] = useState('');
  const [noteTarget, setNoteTarget] = useState('');
  const [noteText, setNoteText] = useState('');
  const [tagText, setTagText] = useState('');
  const [tagNames, setTagNames] = useState<string[]>([]);
  const [analysis, setAnalysis] = useState<null | { started: number; job?: AnalysisJob; error?: string }>(null);
  const [jobs, setJobs] = useState<AnalysisJob[] | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<ReviewStatusOption[] | null>(null);

  const t = g?.table ?? null;
  const a = (t?.attributes ?? {}) as Record<string, unknown>;

  // Tag names for type-ahead.
  useEffect(() => {
    if (!t) return;
    allTags().then((all) => setTagNames(all.map((x) => x.name).sort((x, y) => x.localeCompare(y)))).catch(() => undefined);
  }, [t]);

  // The review statuses the catalog accepts.
  useEffect(() => {
    let active = true;
    reviewStatuses().then((s) => active && setStatuses(s));
    return () => {
      active = false;
    };
  }, []);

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

  const assets = useMemo(() => {
    if (!t || !g) return [];
    return [
      { id: t.id, label: 'The table' },
      ...g.columns.map((c) => ({ id: c.instance.id, label: `Column ${c.instance.name}` })).sort((x, y) => x.label.localeCompare(y.label)),
    ];
  }, [t, g]);

  const act = async (label: string, fn: () => Promise<void>, message: string) => {
    setBusy(label);
    setError(null);
    setDone('');
    try {
      await fn();
      setDone(message);
      onChanged();
    } catch (e) {
      setError(`${label} failed: ${(e as Error).message}`);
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
      setDone('The analysis finished; the profile below is the new one.');
      onChanged();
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
        run: () => act('Removing the tag', run, `Removed the tag ${name}; the catalog deleted it.`),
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
      run: () => act('Deleting the note', () => deleteNote(n), 'Deleted the note.'),
    });

  if (loadError) return <Alert variant="error">The catalog could not be read: {loadError}</Alert>;
  if (!g) return <Loading message="Reading the catalog…" />;

  const runButton = (
    <Button
      size="small"
      onClick={() => void startAnalysis()}
      loading={!!analysis && !analysis.error}
      disabled={table.provider !== 'cas' || (!!analysis && !analysis.error)}
      title={table.provider !== 'cas' ? 'Run the analysis of a compute table in SAS Information Catalog' : undefined}
    >
      {t ? 'Run a new analysis' : 'Run an analysis'}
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
  const review = String(a.reviewStatus ?? 'none') || 'none';
  const reviewOptions = statuses && !statuses.some((s) => s.value === review) ? [...statuses, { value: review, label: reviewLabel(review) }] : statuses;
  const termCount = g.tableTerms.length + g.columns.reduce((n, c) => n + c.terms.length, 0);
  const noteCount = g.tableNotes.length + g.columns.reduce((n, c) => n + c.notes.length, 0);
  const important = String(a.mostImportantFields ?? '').split(/[,;]\s*/).filter(Boolean);
  const attrRows = Object.entries(a).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object').sort(([x], [y]) => x.localeCompare(y));
  const columnNotes = g.columns.filter((c) => c.notes.length > 0);
  const columnTerms = g.columns.filter((c) => c.terms.length > 0);

  return (
    <div className="tgov">
      {/* Summary: every figure jumps to its card. */}
      <div className="tgov__summary">
        <ul className="tgov__tiles" aria-label="Summary">
          <li>
            <button type="button" onClick={() => jumpTo(`${formId}-review`)}>
              <span className="tgov__tile-label">Review status</span>
              <ReviewChip value={review} />
            </button>
          </li>
          <li>
            <button type="button" onClick={() => jumpTo(`${formId}-about`)}>
              <span className="tgov__tile-label">Profile</span>
              <span className="tgov__tile-value tgov__tile-value--small">
                {a.analysisTimeStamp ? formatWhen(String(a.analysisTimeStamp)) : 'Not profiled yet'}
              </span>
            </button>
          </li>
          {Number.isFinite(completeness) && (
            <li>
              <button type="button" onClick={() => jumpTo(`${formId}-about`)}>
                <span className="tgov__tile-label">Completeness</span>
                <span className="tgov__tile-value">{formatStat(completeness)}%</span>
                <span className="tgov__meter" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(100, completeness))}%` }} /></span>
              </button>
            </li>
          )}
          {([
            ['terms', 'Terms', termCount],
            ['tags', 'Tags', g.tags.length],
            ['contacts', 'Contacts', g.contacts.length],
            ['notes', 'Notes', noteCount],
          ] as const).map(([id, label, n]) => (
            <li key={id}>
              <button type="button" onClick={() => jumpTo(`${formId}-${id}`)}>
                <span className="tgov__tile-label">{label}</span>
                <span className="tgov__tile-value">{n.toLocaleString()}</span>
              </button>
            </li>
          ))}
        </ul>
        {runButton}
      </div>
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

      <div className="tgov__grid">
        {/* About */}
        <section className="tgov__card" aria-labelledby={`${formId}-about`}>
          <h3 id={`${formId}-about`} tabIndex={-1}>About</h3>
          {t.description && <p>{t.description}</p>}
          <dl className="tdetails__list">
            {a.rowCount !== undefined && <div><dt>Rows</dt><dd>{formatStat(Number(a.rowCount))}</dd></div>}
            {a.columnCount !== undefined && <div><dt>Columns</dt><dd>{formatStat(Number(a.columnCount))}</dd></div>}
            {a.dataSize !== undefined && <div><dt>Size</dt><dd>{formatBytes(Number(a.dataSize))}</dd></div>}
            {a.dateModified !== undefined && <div><dt>Data changed</dt><dd>{formatWhen(String(a.dateModified))}</dd></div>}
            {t.createdBy && <div><dt>In the catalog since</dt><dd>{formatWhen(t.creationTimeStamp)} by {t.createdBy}</dd></div>}
          </dl>
          {important.length > 0 && (
            <>
              <h4>Most important columns</h4>
              <p>{important.map((c) => <span key={c} className="tables-chip">{c}</span>)}</p>
            </>
          )}
        </section>

        {/* Review status */}
        <section className="tgov__card" aria-labelledby={`${formId}-review`}>
          <h3 id={`${formId}-review`} tabIndex={-1}>Review status</h3>
          <p className="tgov__hint">A data steward&rsquo;s verdict on the table, as SAS Information Catalog shows it.</p>
          {!reviewOptions && <Loading size="small" />}
          {reviewOptions && (
            <div className="tgov__radios" role="radiogroup" aria-labelledby={`${formId}-review`}>
              {reviewOptions.map((r) => (
                <label key={r.value} className={`tgov__radio${review === r.value ? ' tgov__radio--on' : ''}`}>
                  <input
                    type="radio"
                    name={`${formId}-review`}
                    checked={review === r.value}
                    disabled={!!busy}
                    aria-describedby={r.description ? `${formId}-rv-${r.value}` : undefined}
                    onChange={() => void act('Setting the review status', () => setReviewStatus(t.id, r.value), `Review status set to ${r.label}.`)}
                  />
                  <span className="tgov__radio-text">
                    <ReviewChip value={r.value} />
                    {r.description && <span id={`${formId}-rv-${r.value}`} className="tgov__radio-desc">{r.description}</span>}
                  </span>
                </label>
              ))}
            </div>
          )}
        </section>

        {/* Terms */}
        <section className="tgov__card tgov__card--wide" aria-labelledby={`${formId}-terms`}>
          <h3 id={`${formId}-terms`} tabIndex={-1}>Glossary terms <span className="tgov__count">{termCount}</span></h3>
          <p className="tgov__hint">Point at a term for a summary; select it for everything about it, its parent and child terms.</p>
          <h4>On the table</h4>
          <ul className="tgov__chips" aria-label="Terms of the table">
            {g.tableTerms.length === 0 && <li className="tstats__muted">No term on the table.</li>}
            {g.tableTerms.map((x) => (
              <TermChip
                key={x.relId}
                as="li"
                term={x}
                disabled={!!busy}
                onRemove={() => void act('Removing the term', () => removeRelationship(x.relId), `Removed the term ${x.name}.`)}
              />
            ))}
          </ul>
          <h4>On columns{columnTerms.length > 0 ? ` (${columnTerms.length})` : ''}</h4>
          {columnTerms.length === 0 && <p className="tstats__muted">No term on a column.</p>}
          {columnTerms.length > 0 && (
            <ul className="tgov__colterms">
              {columnTerms.map((c) => (
                <li key={c.instance.id}>
                  <span className="tgov__colname">{c.instance.name}</span>
                  <span className="tgov__colchips">
                    {c.terms.map((x) => (
                      <TermChip
                        key={x.relId}
                        term={x}
                        disabled={!!busy}
                        removeLabel={`Remove the term ${x.name} from ${c.instance.name}`}
                        onRemove={() => void act('Removing the term', () => removeRelationship(x.relId), `Removed the term ${x.name} from ${c.instance.name}.`)}
                      />
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="tgov__add">
            <label htmlFor={`${formId}-tt`} className="tables-field-label">Assign a term to</label>
            <select id={`${formId}-tt`} className="sas-input" value={termTarget || t.id} onChange={(e) => setTermTarget(e.target.value)}>
              {assets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
            <Picker<CatalogInstance>
              label="Find a glossary term"
              placeholder="Find a term (2+ letters)"
              search={searchTerms}
              disabled={!!busy}
              render={(x) => (
                <>
                  <strong>{x.name}</strong>
                  {x.attributes?.status ? <span className="tstats__muted"> · {String(x.attributes.status)}</span> : null}
                  {x.description && <span className="tgov__desc">{x.description}</span>}
                </>
              )}
              onPick={(x) => {
                const target = termTarget || t.id;
                const label = assets.find((s) => s.id === target)?.label.toLowerCase() ?? 'the table';
                void act('Assigning the term', () => assignTerm(x.id, target).then(() => undefined), `Assigned ${x.name} to ${label}.`);
              }}
            />
          </div>
        </section>

        {/* Tags */}
        <section className="tgov__card" aria-labelledby={`${formId}-tags`}>
          <h3 id={`${formId}-tags`} tabIndex={-1}>Tags <span className="tgov__count">{g.tags.length}</span></h3>
          <ul className="tgov__chips" aria-label="Tags">
            {g.tags.length === 0 && <li className="tstats__muted">No tag.</li>}
            {g.tags.map((x) => (
              <li key={x.id} className="tables-chip">
                {x.name}
                <IconButton size="small" aria-label={`Remove the tag ${x.name}`} disabled={!!busy} onClick={() => void removeTagAsk(x.id, x.name)}>
                  <CloseIcon />
                </IconButton>
              </li>
            ))}
          </ul>
          <form
            className="tgov__add tgov__add--row"
            onSubmit={(e) => {
              e.preventDefault();
              const name = tagText.trim();
              if (!name) return;
              void act('Adding the tag', () => addTag(t.id, name), `Added the tag ${name}.`).then(() => setTagText(''));
            }}
          >
            <label htmlFor={`${formId}-tag`} className="sr-only">Tag</label>
            <input id={`${formId}-tag`} className="sas-input" list={`${formId}-tags-list`} value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder="Add a tag (new or existing)" />
            <datalist id={`${formId}-tags-list`}>{tagNames.map((n) => <option key={n} value={n} />)}</datalist>
            <Button type="submit" size="small" variant="secondary" disabled={!tagText.trim() || !!busy}>Add</Button>
          </form>
        </section>

        {/* Contacts */}
        <section className="tgov__card" aria-labelledby={`${formId}-contacts`}>
          <h3 id={`${formId}-contacts`} tabIndex={-1}>Contacts <span className="tgov__count">{g.contacts.length}</span></h3>
          <ul className="tgov__chips" aria-label="Contacts">
            {g.contacts.length === 0 && <li className="tstats__muted">No contact.</li>}
            {g.contacts.map((x) => (
              <li key={x.relId} className="tables-chip" title={x.addedBy ? `Added by ${x.addedBy}` : undefined}>
                {x.name}{x.principalType === 'group' ? ' (group)' : ''}
                <IconButton size="small" aria-label={`Remove the contact ${x.name}`} disabled={!!busy}
                  onClick={() => void act('Removing the contact', () => removeRelationship(x.relId), `Removed the contact ${x.name}.`)}>
                  <CloseIcon />
                </IconButton>
              </li>
            ))}
          </ul>
          <div className="tgov__add">
            <Picker<Identity>
              label="Find a user or group"
              placeholder="Find a user or group (2+ letters)"
              search={searchIdentities}
              disabled={!!busy}
              render={(x) => (
                <>
                  <strong>{x.name}</strong> <span className="tstats__muted">{x.kind === 'group' ? 'group' : x.id}</span>
                </>
              )}
              onPick={(x) => void act('Adding the contact', () => addContact(t.id, x), `Added ${x.name} as a contact.`)}
            />
          </div>
        </section>

        {/* Notes */}
        <section className="tgov__card tgov__card--wide" aria-labelledby={`${formId}-notes`}>
          <h3 id={`${formId}-notes`} tabIndex={-1}>Notes <span className="tgov__count">{noteCount}</span></h3>
          {g.tableNotes.length === 0 && columnNotes.length === 0 && <p className="tstats__muted">No notes.</p>}
          <ul className="tgov__notes">
            {[
              ...g.tableNotes.map((n) => ({ n, where: 'the table' })),
              ...columnNotes.flatMap((c) => c.notes.map((n) => ({ n, where: `column ${c.instance.name}` }))),
            ].map(({ n, where }) => (
              <li key={n.relId}>
                <div className="tgov__note-head">
                  <span className="tgov__colname">{where === 'the table' ? 'Table' : where.replace(/^column /, '')}</span>
                  <span className="tstats__muted">{n.createdBy}{n.createdAt ? `, ${formatWhen(n.createdAt)}` : ''}</span>
                  <IconButton size="small" variant="danger" aria-label={`Delete the note on ${where}`} disabled={!!busy} onClick={() => deleteNoteAsk(n, where)}>
                    <CloseIcon />
                  </IconButton>
                </div>
                <p className="tgov__note-text">{n.contents}</p>
              </li>
            ))}
          </ul>
          <form
            className="tgov__add"
            onSubmit={(e) => {
              e.preventDefault();
              const text = noteText.trim();
              if (!text) return;
              const target = noteTarget || t.id;
              const label = assets.find((s) => s.id === target)?.label.toLowerCase() ?? 'the table';
              void act('Adding the note', () => addNote(target, text), `Added a note to ${label}.`).then(() => setNoteText(''));
            }}
          >
            <label htmlFor={`${formId}-nt`} className="tables-field-label">Add a note to</label>
            <select id={`${formId}-nt`} className="sas-input" value={noteTarget || t.id} onChange={(e) => setNoteTarget(e.target.value)}>
              {assets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
            <label htmlFor={`${formId}-ntext`} className="sr-only">Note</label>
            <textarea id={`${formId}-ntext`} className="sas-input" rows={3} value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder="What should the next person know?" />
            <div><Button type="submit" size="small" variant="secondary" disabled={!noteText.trim() || !!busy}>Add the note</Button></div>
          </form>
        </section>

        {/* History */}
        <section className="tgov__card tgov__card--wide" aria-labelledby={`${formId}-hist`}>
          <h3 id={`${formId}-hist`}>History</h3>
          <HistorySection tableKey={tableKey(table)} governance={g} />
        </section>

        {/* Analysis runs */}
        <section className="tgov__card" aria-labelledby={`${formId}-runs`}>
          <h3 id={`${formId}-runs`}>Analysis runs</h3>
          <p className="tstats__muted">The catalog names its jobs by table name only, so these are the jobs for any table named {table.name}.</p>
          {jobsError && <p className="tgov__error">{jobsError}</p>}
          {!jobs && !jobsError && <Loading size="small" />}
          {jobs && jobs.length === 0 && <p className="tstats__muted">No analysis job found.</p>}
          {jobs && jobs.length > 0 && (
            <ul className="tgov__runs">
              {jobs.map((j) => (
                <li key={j.id}>
                  {formatWhen(j.creationTimeStamp)} <span className="tstats__muted">by {j.createdBy}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* All attributes */}
        <section className="tgov__card" aria-labelledby={`${formId}-attrs`}>
          <details>
            <summary><h3 id={`${formId}-attrs`}>All catalog attributes ({attrRows.length})</h3></summary>
            <dl className="tdetails__list">
              {attrRows.map(([k, v]) => (
                <div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>
              ))}
            </dl>
          </details>
        </section>
      </div>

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
