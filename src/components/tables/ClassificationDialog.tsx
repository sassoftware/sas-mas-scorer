// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Changes the classification of a column, as SAS Data Governance does: the
 * analysis suggestions stay, the chosen one is marked as set by a user and
 * decides what the column shows, privacy included. The write is made as the
 * signed-in user; a refusal (for one, without the catalog's reclassification
 * permission) is shown as it comes back.
 */

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Alert, Button, Loading, Modal } from '../common';
import { classificationChoices, setClassification, type Classification, type ClassificationLink } from '../../api/tables/profile';
import { formatStat } from './format';
import { PrivacyBadge, SampleNote } from './catalogBits';

const NONE_ID = 'UNASSIGNED';

interface Props {
  column: { id: string; name: string; label?: string };
  /** The column's classification links, the one it shows first. */
  links: ClassificationLink[];
  onClose: () => void;
  /** Called after a save went through (read the classifications again). */
  onSaved: () => void;
}

interface Row {
  c: Classification;
  extra?: React.ReactNode;
}

export const ClassificationDialog: React.FC<Props> = ({ column, links, onClose, onSaved }) => {
  const id = useId();
  const current = links[0];
  const firstRef = useRef<HTMLInputElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const [choices, setChoices] = useState<Classification[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | undefined>(current?.termInstanceId);
  const [find, setFind] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    classificationChoices()
      .then((c) => active && setChoices(c))
      .catch((e) => active && setLoadError((e as Error).message));
    return () => {
      active = false;
    };
  }, []);

  // The current one, then the suggestions by score.
  const top = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const seen = new Set<string>();
    const add = (c: Classification, extra: React.ReactNode) => {
      if (seen.has(c.termInstanceId) || c.id === NONE_ID) return;
      seen.add(c.termInstanceId);
      out.push({ c, extra });
    };
    if (current) {
      add(current, (
        <>
          <span className="tclass__tag">current</span>
          {current.userAssigned && <span className="tclass__tag tclass__tag--user"><span aria-hidden="true">✎ </span>set by a user</span>}
          {current.score !== undefined && <span className="tclass__score">score {formatStat(current.score)}</span>}
        </>
      ));
    }
    [...links]
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))
      .forEach((l) => add(l, <span className="tclass__score">suggested{l.score !== undefined ? ` · score ${formatStat(l.score)}` : ''}</span>));
    return out;
  }, [current, links]);

  const none = useMemo(() => choices?.find((c) => c.id === NONE_ID) ?? links.find((l) => l.id === NONE_ID), [choices, links]);

  const rest = useMemo(() => {
    const shown = new Set(top.map((r) => r.c.termInstanceId));
    return (choices ?? []).filter((c) => !shown.has(c.termInstanceId) && c.id !== NONE_ID);
  }, [choices, top]);

  const q = find.trim().toLowerCase();
  const found = q ? rest.filter((c) => `${c.label} ${c.id} ${c.description ?? ''}`.toLowerCase().includes(q)) : rest;

  const all = useMemo(() => [...top.map((r) => r.c), ...(none ? [none] : []), ...rest], [top, none, rest]);
  const choice = all.find((c) => c.termInstanceId === selected);
  const unchanged = !!choice && !!current && choice.termInstanceId === current.termInstanceId && current.userAssigned;

  const save = async () => {
    if (!choice) return;
    setSaving(true);
    setError(null);
    try {
      await setClassification(column.id, choice, links);
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  const option = (c: Classification, extra: React.ReactNode, key: string, ref?: React.Ref<HTMLInputElement>) => {
    const on = c.termInstanceId === selected;
    return (
      <label key={key} className={`tclass__opt${on ? ' tclass__opt--on' : ''}`}>
        <input
          ref={ref}
          type="radio"
          name={`${id}-cls`}
          value={c.termInstanceId}
          checked={on}
          onChange={() => setSelected(c.termInstanceId)}
          aria-describedby={`${id}-${key}-d`}
          disabled={saving}
        />
        <span className="tclass__main">
          <strong>{c.label}</strong>
          {c.id !== c.label && <span className="tclass__id">{c.id}</span>}
          <PrivacyBadge value={c.privacy} showNone />
          {extra}
        </span>
        <span className="tclass__desc" id={`${id}-${key}-d`}>{c.description || 'No description.'}</span>
      </label>
    );
  };

  const currentIsTop = top.length > 0 && !!current && top[0].c.termInstanceId === current.termInstanceId;

  return (
    <Modal
      title={`Change the classification of ${column.name}`}
      onClose={onClose}
      size="large"
      className="tclass"
      initialFocusRef={currentIsTop ? firstRef : findRef}
      footer={
        <>
          <span className="tclass__result" aria-live="polite">
            {choice ? (
              <>
                After saving: <strong>{choice.label}</strong>, privacy <PrivacyBadge value={choice.privacy} showNone />
              </>
            ) : (
              'Choose a classification.'
            )}
          </span>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => void save()} loading={saving} disabled={!choice || unchanged || saving}>Save</Button>
        </>
      }
    >
      <div className="tclass__body">
        <p className="tclass__intro">
          {column.label && <><span className="tclass__label">{column.label}</span>. </>}
          The analysis suggestions stay; your choice is marked as set by a user and decides what the column shows, privacy
          included, also after a new analysis. Changing it needs the catalog&rsquo;s reclassification permission. <SampleNote />
        </p>
        {error && (
          <Alert variant="error" title="The classification was not changed">
            {error}
            {/\b(401|403)\b|forbidden|not authori[sz]ed|permission/i.test(error) ? ' You may not have the catalog’s reclassification permission.' : ''}
          </Alert>
        )}

        <fieldset className="tclass__set">
          <legend>Current and suggested</legend>
          {top.length === 0 && <p className="tstats__muted">The analysis suggested no classification for this column.</p>}
          {top.map((r, i) => option(r.c, r.extra, `t${i}`, i === 0 ? firstRef : undefined))}
        </fieldset>

        {none && (
          <fieldset className="tclass__set">
            <legend>None fits</legend>
            {option(none, <span className="tclass__score">for when none of the suggestions is right</span>, 'u')}
          </fieldset>
        )}

        <fieldset className="tclass__set">
          <legend>All classifications</legend>
          <div className="tclass__find">
            <label htmlFor={`${id}-find`}>Find</label>
            <input
              ref={findRef}
              id={`${id}-find`}
              type="search"
              className="sas-input"
              placeholder="Name, ID or description"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              aria-controls={`${id}-all`}
            />
            <span className="tstats__muted" role="status" aria-live="polite">
              {choices ? `${found.length.toLocaleString()} of ${rest.length.toLocaleString()} shown` : ''}
            </span>
          </div>
          {loadError && <Alert variant="error">The classifications could not be read: {loadError}</Alert>}
          {!choices && !loadError && <Loading size="small" message="Reading the classifications…" />}
          <div id={`${id}-all`} className="tclass__list">
            {choices && found.length === 0 && <p className="tstats__muted">No classification matches &ldquo;{find.trim()}&rdquo;.</p>}
            {found.map((c) => option(c, null, `a-${c.termInstanceId}`))}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
};

export default ClassificationDialog;
