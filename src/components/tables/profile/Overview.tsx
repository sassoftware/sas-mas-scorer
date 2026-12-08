// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The default view's first row: the table at a glance (the catalog's table
 * figures with marks for what changed since the analysis before, private
 * data, the catalog's "Most important columns") and the governance card
 * (description, review status, counts of terms, notes, contacts and tags
 * whose lists open on hover, focus or select).
 */

import React from 'react';
import { num, str } from '../../../api/tables/profile';
import { GovernanceLink } from '../catalogBits';
import { formatBytes, formatStat, formatWhen } from '../format';
import { Button } from '../../common';
import type { ProfileCtx } from './context';
import { FlagIcon, Help, LockIcon, NoteLine, Popover, ReviewBadge, Section, ShieldIcon, Since, TermLine } from './bits';
import { dateKind, governanceItems, importantColumns, namesOf, privacyCounts, reviewChangeNote, shortDate } from './model';

const langCount = (t: Record<string, unknown>) => str(t.languagesIdentified).split(',').filter(Boolean).length;

export const Glance: React.FC<{ ctx: ProfileCtx; onShowPrivate: () => void }> = ({ ctx, onShowPrivate }) => {
  const { latest, previous, cat } = ctx;
  const t = latest.table;
  const pt = previous?.table;
  const since = previous ? formatWhen(previous.analysedAt) : undefined;
  const names = namesOf(latest);
  const dateCols = names.filter((n) => dateKind(latest.columns.get(n.toUpperCase())?.attributes)).length;
  const pc = privacyCounts(cat, latest);
  const priv = str(t.informationPrivacy) === 'private' || pc.private > 0 || pc.sensitive > 0;
  const important = importantColumns(t);
  const help = (k: string) => <Help text={cat.metricHelp(k)} name={cat.metricLabel(k)} />;

  const tiles: Array<{ k: string; label: string; value: React.ReactNode; foot?: React.ReactNode }> = [
    { k: 'rowCount', label: 'Rows', value: <>{formatStat(num(t.rowCount))}<Since k="rowCount" now={t.rowCount} then={pt?.rowCount} since={since} /></> },
    {
      k: 'columnCount', label: 'Columns', value: <>{formatStat(num(t.columnCount))}<Since k="columnCount" now={t.columnCount} then={pt?.columnCount} since={since} /></>,
      foot: `${dateCols} date ${dateCols === 1 ? 'column' : 'columns'}`,
    },
    {
      k: 'completenessPercent', label: 'Completeness',
      value: <>{num(t.completenessPercent) === null ? '–' : `${formatStat(num(t.completenessPercent))}%`}<Since k="completenessPercent" now={t.completenessPercent} then={pt?.completenessPercent} since={since} better="up" /></>,
      foot: 'all cells',
    },
    { k: 'dataSize', label: 'Data size', value: <>{num(t.dataSize) === null ? '–' : formatBytes(num(t.dataSize)!)}<Since k="dataSize" now={t.dataSize} then={pt?.dataSize} since={since} /></> },
    {
      k: 'languagesIdentified', label: 'Languages',
      value: <>{formatStat(langCount(t))}{pt && <Since k="languages" now={langCount(t)} then={langCount(pt)} since={since} />}</>,
      foot: 'in text',
    },
    { k: 'analysisTimeStamp', label: 'Analysed', value: <span className="tprof-tile__date">{shortDate(latest.analysedAt)}</span>, foot: new Date(latest.analysedAt).toLocaleTimeString(undefined, { timeStyle: 'short' }) },
  ];

  const copy = () => ({
    header: ['Figure', 'Value', 'Previous analysis'],
    rows: [
      ['Rows', num(t.rowCount), num(pt?.rowCount)],
      ['Columns', num(t.columnCount), num(pt?.columnCount)],
      ['Completeness %', num(t.completenessPercent), num(pt?.completenessPercent)],
      ['Data size (bytes)', num(t.dataSize), num(pt?.dataSize)],
      ['Languages', langCount(t), pt ? langCount(pt) : null],
      ['Analysed', latest.analysedAt, previous?.analysedAt ?? null],
      ['Private columns', pc.private, null],
      ['Candidate columns', pc.candidate, null],
      ['Most important columns', important.join(', '), null],
    ],
  });

  return (
    <Section id="tprof-glance" title="Table at a glance" description={`From the analysis of ${formatWhen(latest.analysedAt)}.`} copy={copy}>
      <ul className="tprof-tiles">
        {tiles.map((x) => (
          <li key={x.k} className="tprof-tile">
            <span className="tprof-tile__label">{x.label}{help(x.k)}</span>
            <span className="tprof-tile__value">{x.value}</span>
            {x.foot && <span className="tprof-tile__foot">{x.foot}</span>}
          </li>
        ))}
      </ul>
      <div className={`tprof-privline${priv ? '' : ' tprof-privline--ok'}`}>
        {priv ? <LockIcon /> : <ShieldIcon />}
        <span>
          <strong>{priv ? 'Contains private data' : 'No private data found'}</strong>:{' '}
          {[`${pc.private} private ${pc.private === 1 ? 'column' : 'columns'}`, ...(pc.sensitive ? [`${pc.sensitive} sensitive`] : []), `${pc.candidate} candidate ${pc.candidate === 1 ? 'column' : 'columns'}`].join(', ')}.
        </span>
        <Help
          name="private data"
          text={`Table: ${cat.metricLabel('informationPrivacy')} = ${str(t.informationPrivacy) || 'none'}. The column counts come from each column's privacy (a classification a user set wins over the suggestion). ${cat.metricHelp('informationPrivacy') ?? ''}`}
        />
        {(pc.private > 0 || pc.sensitive > 0) && (
          <button type="button" className="tables-link" onClick={onShowPrivate}>Show private columns</button>
        )}
      </div>
      {important.length > 0 && (
        <div className="tprof-implist">
          <span className="tprof-badge tprof-badge--imp"><FlagIcon />Important</span>
          <Help name="Important" text={`The catalog's “${cat.metricLabel('mostImportantFields')}” for this table. ${cat.metricHelp('mostImportantFields') ?? ''}`} />
          {important.map((c) => (
            <button key={c} type="button" className="tprof-chipbtn" onClick={() => ctx.openColumn(c)}>{c}</button>
          ))}
        </div>
      )}
    </Section>
  );
};

export const GovernanceCard: React.FC<{ ctx: ProfileCtx; onOpenGovernance: () => void }> = ({ ctx, onOpenGovernance }) => {
  const { g, rows, current } = ctx;
  const items = governanceItems(g);
  const terms = items.filter((i) => i.kind === 'term');
  const notes = items.filter((i) => i.kind === 'note');
  const note = reviewChangeNote(rows);
  const status = str(g.table?.attributes?.reviewStatus) || current?.reviewStatus;
  const on = (n?: string) =>
    n ? <button type="button" className="tables-link" onClick={() => ctx.openColumn(n)}>{n}</button> : 'the table';
  const count = (n: number, label: string, title: string, body: React.ReactNode) =>
    n === 0 ? (
      <span className="tprof-count"><strong>0</strong><span>{label}</span></span>
    ) : (
      <Popover trigger={<><strong>{n}</strong><span>{label}</span></>} label={`${n} ${label.toLowerCase()}. Show the list`} title={title} className="tprof-count tprof-count--btn" align="right">
        {body}
      </Popover>
    );

  return (
    <Section id="tprof-gov" title="Governance" description="Current state. Editing happens in the Governance tab." className="tprof-govcard">
      <dl className="tprof-dl">
        <dt>Description</dt>
        <dd>{g.table?.description ? g.table.description : <em className="tstats__muted">No description</em>}</dd>
        <dt>Review status</dt>
        <dd>
          <ReviewBadge value={status || 'none'} />
          {note && <p className="tprof-note">{note}</p>}
        </dd>
      </dl>
      <div className="tprof-counts">
        {count(terms.length, 'Terms', `Terms (${terms.length})`, terms.map((x) => <TermLine key={x.term!.relId} term={x.term!} on={on(x.on)} />))}
        {count(notes.length, 'Notes', `Notes (${notes.length})`, notes.map((x) => <NoteLine key={x.note!.relId} text={x.note!.contents} by={x.addedBy} at={x.addedAt} on={on(x.on)} />))}
        {count(g.contacts.length, 'Contacts', `Contacts (${g.contacts.length})`, g.contacts.map((c) => (
          <div key={c.relId} className="tprof-item">
            <div className="tprof-item__head"><strong>{c.name}</strong><span className="tprof-item__on">{c.principalType === 'group' ? 'Group' : 'User'}</span></div>
            <p className="tprof-item__meta">Contact for the table. Added {c.addedAt ? formatWhen(c.addedAt) : ''}{c.addedBy ? ` by ${c.addedBy}` : ''}</p>
          </div>
        )))}
        {count(g.tags.length, 'Tags', `Tags (${g.tags.length})`, (
          <>
            {g.tags.map((t) => (
              <div key={t.id} className="tprof-item"><div className="tprof-item__head"><span aria-hidden="true">#</span><strong>{t.name}</strong></div></div>
            ))}
            <p className="tprof-item__meta">Tags do not record when the table was added to them or by whom.</p>
          </>
        ))}
      </div>
      <p className="tprof-note">Hover, focus or select a number to see the items.</p>
      <div className="tprof-actions">
        <Button size="small" variant="secondary" onClick={onOpenGovernance}>Open Governance tab</Button>
        <GovernanceLink instanceId={g.table?.id} />
      </div>
    </Section>
  );
};
