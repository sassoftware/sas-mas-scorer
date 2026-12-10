// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Small pieces every view of a table uses to show what SAS Information
 * Catalog says: a column's classification and privacy, a completeness bar
 * (filled, missing, blank), a mark for what changed since the previous
 * analysis, a link to the asset in SAS Data Governance, a note for figures
 * the catalog works out from a sample, and a Copy button. Nothing here
 * relies on colour alone: every state has an icon or text.
 */

import React, { useState } from 'react';
import { getSasViyaUrl } from '../../config';
import { governanceUrl, privacyLabel, type ClassificationLink } from '../../api/tables/profile';
import { copyCells, type Cell } from '../../utils/tables/clipboard';
import { formatStat } from './format';

// --- Privacy ---

const PRIVACY_MARK: Record<string, string> = { private: '🔒', sensitive: '⚠', candidate: '◎' };

/** A privacy suggestion as its badge shows it: "⚠ Sensitive". */
export const privacyText = (v: string): string => `${PRIVACY_MARK[v] ?? '•'} ${privacyLabel(v)}`;

/** What the privacy marks stand for, for a legend or a tooltip. */
export const PRIVACY_LEGEND = `${PRIVACY_MARK.private} private, ${PRIVACY_MARK.sensitive} sensitive, ${PRIVACY_MARK.candidate} candidate`;

/**
 * A column's information privacy suggestion, as an icon and a word; `iconOnly`
 * (where space is tight, as under a grid header) keeps the word in the
 * tooltip and for screen readers. "none"/"notSensitive" show nothing unless `showNone`.
 */
export const PrivacyBadge: React.FC<{ value?: string; showNone?: boolean; compact?: boolean; iconOnly?: boolean }> = ({ value, showNone, compact, iconOnly }) => {
  const v = (value ?? '').trim();
  const quiet = !v || v === 'none' || v === 'notSensitive';
  if (quiet && !showNone) return null;
  const label = quiet ? 'Not private' : privacyLabel(v);
  const tip = `Information privacy suggestion: ${label}. The catalog suggests it from the column's classification (worked out from a sample of rows, 500 by default).`;
  if (iconOnly && !quiet) {
    return (
      <span className={`tcat-privacy tcat-privacy--icon tcat-privacy--${v.replace(/[^a-z]/gi, '').toLowerCase()}`} title={tip}>
        <span aria-hidden="true">{PRIVACY_MARK[v] ?? '•'}</span>
        <span className="sr-only">Privacy: {label}</span>
      </span>
    );
  }
  return (
    <span className={`tcat-privacy tcat-privacy--${quiet ? 'none' : v.replace(/[^a-z]/gi, '').toLowerCase()}`} title={tip}>
      {!quiet && <span aria-hidden="true">{PRIVACY_MARK[v] ?? '•'} </span>}
      {compact ? <span className="sr-only">Privacy: </span> : null}
      {label}
    </span>
  );
};

// --- Classification ---

/** The classification a column shows, with "set by a user" when someone chose it. */
export const ClassificationChip: React.FC<{ link?: ClassificationLink; fallbackId?: string }> = ({ link, fallbackId }) => {
  if (!link && !fallbackId) return null;
  const label = link?.label ?? fallbackId!;
  const tip = [
    `Classification: ${label}${link?.id && link.id !== label ? ` (${link.id})` : ''}`,
    link?.userAssigned ? 'Set by a user.' : link?.score !== undefined ? `Suggested by the analysis (score ${formatStat(link.score)}).` : '',
    link?.description ?? '',
    'Classifications are worked out from a sample of rows (500 by default).',
  ].filter(Boolean).join('\n');
  return (
    <span className={`tcat-class${link?.userAssigned ? ' tcat-class--user' : ''}`} title={tip}>
      {link?.userAssigned && <span aria-hidden="true">✎ </span>}
      <span className="tcat-class__text">{label}</span>
      {link?.userAssigned && <span className="sr-only"> (set by a user)</span>}
    </span>
  );
};

/** A short note that a figure comes from a sample. */
export const SampleNote: React.FC<{ what?: string }> = ({ what = 'Classification, privacy and patterns' }) => (
  <span className="tcat-sample" title={`${what} are worked out from a sample of rows (500 by default in SAS Information Catalog).`}>
    from a sample (500 rows by default)
  </span>
);

// --- Completeness ---

/** Filled / missing / blank as one thin bar, with the numbers in its text and tooltip. */
export const CompletenessBar: React.FC<{ rows: number | null; missing: number | null; blank?: number | null; percent?: number | null; width?: number }> = ({
  rows, missing, blank, percent, width = 72,
}) => {
  const total = rows ?? 0;
  const miss = Math.max(0, missing ?? 0);
  const blanks = Math.max(0, Math.min(blank ?? 0, miss));
  const missOnly = miss - blanks;
  const filled = Math.max(0, total - miss);
  const pct = percent ?? (total ? (filled / total) * 100 : null);
  const share = (n: number) => (total ? `${(n / total) * 100}%` : '0%');
  const tip = total
    ? `${formatStat(filled)} filled, ${formatStat(missOnly)} missing${blanks ? `, ${formatStat(blanks)} blank` : ''} of ${formatStat(total)} rows`
    : 'No row count';
  return (
    <span className="tcat-comp" title={tip}>
      <span className="tcat-comp__track" style={{ width }} aria-hidden="true">
        <span className="tcat-comp__filled" style={{ width: share(filled) }} />
        <span className="tcat-comp__missing" style={{ width: share(missOnly) }} />
        <span className="tcat-comp__blank" style={{ width: share(blanks) }} />
      </span>
      {pct !== null && <span className="tcat-comp__pct">{formatStat(Math.round(pct * 10) / 10)}%</span>}
      <span className="sr-only">{tip}</span>
    </span>
  );
};

// --- Change since the previous analysis ---

/**
 * "▲ 300" / "▼ 10 pts" next to a value that changed since the previous
 * analysis; nothing when it did not. `better` colours it (with the arrow and
 * text, never alone).
 */
export const ChangeMark: React.FC<{
  now: number | null | undefined;
  then: number | null | undefined;
  unit?: '%' | 'pts' | '';
  better?: 'up' | 'down';
  since?: string;
  format?: (n: number) => string;
}> = ({ now, then, unit = '', better, since, format = (n) => formatStat(n) }) => {
  if (now === null || now === undefined || then === null || then === undefined || now === then) return null;
  const d = now - then;
  const up = d > 0;
  const good = better ? (better === 'up') === up : null;
  const amount = `${format(Math.abs(Math.round(d * 100) / 100))}${unit === 'pts' ? ' pts' : unit}`;
  return (
    <span
      className={`tcat-change${good === null ? '' : good ? ' tcat-change--good' : ' tcat-change--bad'}`}
      title={`${up ? 'Up' : 'Down'} ${amount} since the analysis${since ? ` of ${since}` : ' before'} (was ${format(then)}${unit === 'pts' ? '%' : unit})`}
    >
      <span aria-hidden="true">{up ? '▲' : '▼'}</span>
      <span className="sr-only">{up ? 'up' : 'down'} </span>
      {amount}
    </span>
  );
};

// --- Link into SAS Data Governance ---

/** "Open in SAS Data Governance" for a catalog asset (opens in a new window). */
export const GovernanceLink: React.FC<{ instanceId?: string; children?: React.ReactNode; title?: string }> = ({ instanceId, children, title }) => {
  if (!instanceId) return null;
  const href = governanceUrl(getSasViyaUrl(), instanceId);
  return (
    <a className="tcat-ext" href={href} target="_blank" rel="noopener noreferrer" title={title ?? 'Opens SAS Data Governance in a new window'}>
      <span aria-hidden="true">↗ </span>
      {children ?? 'Open in SAS Data Governance'}
      <span className="sr-only"> (opens in a new window)</span>
    </a>
  );
};

// --- Copy ---

/** Copies a block's values (header + rows) for Excel and Teams, as text and as a table. */
export const CopyButton: React.FC<{ get: () => { header: string[]; rows: Cell[][] }; label?: string }> = ({ get, label = 'Copy' }) => {
  const [note, setNote] = useState('');
  const go = () => {
    const { header, rows } = get();
    void copyCells(header, rows).then((r) => {
      setNote(r === 'failed' ? 'Could not copy' : 'Copied');
      setTimeout(() => setNote(''), 2000);
    });
  };
  return (
    <span className="tcat-copy">
      <button type="button" className="tables-link" onClick={go} title="Copy the values (for Excel and Teams)">
        <span aria-hidden="true">⧉ </span>
        {label}
      </button>
      <span className="tcat-copy__note" role="status" aria-live="polite">{note}</span>
    </span>
  );
};
