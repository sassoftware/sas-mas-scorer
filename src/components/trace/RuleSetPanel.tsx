// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * One rule set step of the paths, opened from its node: its rules in the
 * order of the version the decision uses, grouped into IF / ELSE IF chains,
 * with how many rows each rule fired for, and, for the row being played,
 * which of them fired, with the trace's reason and value.
 *
 * What fired comes from the trace rows. The order, the chains and the
 * conditions and actions are the rule set's metadata. A rule with no row did
 * not fire: its conditions were not met, or it was not reached. The trace does
 * not say which, so the panel does not either.
 */

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Badge, Button, Loading } from '../common';
import { getRuleSetBundle, getRuleSetRevisionBundle, type RuleSetBundle } from '../../api/rulesets';
import { ruleSetViewOf } from '../../flow/ruleSetViewCache';
import { ruleFireKey, type TraceAggregate } from '../../utils/trace/aggregate';
import { nodeRuleCounts, ruleChains, type ListedRule } from '../../utils/trace/ruleSetPanel';
import type { TraceRow } from '../../utils/trace/contract';
import { reasonText, rowValueText } from '../../utils/trace/explain';
import type { RecordSelection } from './TracePopulation';
import { focusTraceView } from './focusTraceView';

/** What one row did at the rule set step (each time it passed it). */
export interface RuleSetVisit {
  /** The rule set wrote its row: the rules are what fired (none fired when empty). */
  traced: boolean;
  rules: readonly TraceRow[];
  values: readonly TraceRow[];
}

export interface RuleSetPanelProps {
  nodeId: string;
  label: string;
  ruleSetId: string;
  /** The rule set version the decision revision uses; the latest when it names none. */
  versionId: string | null;
  /** A batch: the counts per rule come from its records. */
  aggregate?: TraceAggregate | null;
  /** The row being played, and what it did here; null when nothing is played. */
  played?: { label: string; visits: RuleSetVisit[] } | null;
  /** Bumped when the panel was opened by the user: it then takes the focus. */
  focusSeq?: number;
  /** The panel follows the player's rule set steps. */
  follow: boolean;
  onFollow: (follow: boolean) => void;
  onShowRecords?: (selection: RecordSelection) => void;
  /** Opens the Sankey view "Inside a rule set" on this rule set. */
  onOpenInside?: (ruleSetId: string) => void;
  /** Opens the node's details (the flow page's side panel). */
  onShowDetails?: () => void;
  onClose: () => void;
}

const pct = (n: number, total: number): string => (total > 0 ? `${Math.round((n / total) * 100)}%` : '0%');

export const RuleSetPanel: React.FC<RuleSetPanelProps> = ({
  nodeId, label, ruleSetId, versionId, aggregate, played, focusSeq, follow, onFollow, onShowRecords, onOpenInside, onShowDetails, onClose,
}) => {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // What had the focus when the user opened the panel; Close gives it back.
  const openerRef = useRef<HTMLElement | null>(null);
  const [bundle, setBundle] = useState<RuleSetBundle | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setBundle(null);
    setFailed(false);
    (versionId ? getRuleSetRevisionBundle(ruleSetId, versionId) : getRuleSetBundle(ruleSetId))
      .then((b) => { if (active) setBundle(b); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [ruleSetId, versionId]);

  useEffect(() => {
    if (!focusSeq) return;
    openerRef.current = document.activeElement as HTMLElement | null;
    headingRef.current?.focus();
  }, [focusSeq]);

  const close = () => {
    const opener = openerRef.current;
    if (opener?.isConnected && opener !== document.body) opener.focus();
    else focusTraceView(headingRef.current);
    onClose();
  };

  const chains = useMemo<ListedRule[][]>(() => (bundle ? ruleChains(ruleSetViewOf(bundle).rules, bundle.rules) : []), [bundle]);
  const known = useMemo(() => new Set(chains.flat().map((r) => r.view.name.toLowerCase())), [chains]);

  // The batch at this node: the rows that reached it, those with a rule set row,
  // those where no rule fired, and per rule the rows it fired for here.
  const counts = useMemo(() => (aggregate ? nodeRuleCounts(aggregate, nodeId) : null), [aggregate, nodeId]);

  // The played row: the rules it fired here, in firing order.
  const playedFired = useMemo(() => {
    if (!played) return null;
    const traced = played.visits.some((v) => v.traced);
    const rows = played.visits.flatMap((v) => v.rules);
    const byName = new Map<string, { order: number; row: TraceRow }>();
    rows.forEach((row, i) => { if (!byName.has(row.id.toLowerCase())) byName.set(row.id.toLowerCase(), { order: i + 1, row }); });
    return { reached: played.visits.length > 0, traced, rows, byName, values: played.visits.flatMap((v) => v.values) };
  }, [played]);

  // Rules the trace names that this version does not have (renamed or removed).
  const unknownFired = useMemo(() => {
    if (!bundle) return [];
    const names = new Set<string>();
    if (counts) for (const n of counts.fired.keys()) if (!known.has(n)) names.add(n);
    if (playedFired) for (const n of playedFired.byName.keys()) if (!known.has(n)) names.add(n);
    return [...names];
  }, [bundle, counts, playedFired, known]);

  const revision = bundle?.detail.majorRevision !== undefined
    ? `${bundle.detail.majorRevision}.${bundle.detail.minorRevision ?? 0}`
    : null;

  const renderRule = ({ view, ors }: ListedRule) => {
    const key = view.name.toLowerCase();
    const rows = counts?.fired.get(key) ?? [];
    const mine = playedFired?.byName.get(key);
    const playedMark = playedFired && playedFired.reached && playedFired.traced
      ? (mine ? 'fired' : 'not')
      : null;
    return (
      <li key={`${view.sequence}-${view.name}`} className={`rs-panel__rule${playedMark === 'fired' ? ' rs-panel__rule--fired' : ''}`}>
        <div className="rs-panel__rule-head">
          <span className="rs-panel__keyword">{view.keyword}</span>
          <span className="rs-panel__rule-name">{view.name}</span>
          {playedMark === 'fired' && <Badge variant="success">✓ Fired{playedFired!.rows.length > 1 ? ` (${mine!.order} of ${playedFired!.rows.length})` : ''}</Badge>}
          {playedMark === 'not' && <span className="rs-panel__not">Did not fire</span>}
        </div>
        {mine && reasonText(mine.row) && <p className="rs-panel__reason">{reasonText(mine.row)}</p>}
        {counts && counts.traced > 0 && (
          <div className="rs-panel__count">
            <span className="rs-panel__bar" aria-hidden="true">
              <span style={{ width: pct(rows.length, counts.traced) }} />
            </span>
            {rows.length > 0 && onShowRecords ? (
              <button
                type="button"
                className="trace-pop__link"
                onClick={() => onShowRecords({ kind: 'rule', key: ruleFireKey(ruleSetId, view.name) })}
                aria-label={`List the ${rows.length} rows ${view.name} fired for`}
              >
                fired for {rows.length.toLocaleString()} of {counts.traced.toLocaleString()} rows ({pct(rows.length, counts.traced)})
              </button>
            ) : (
              <span>fired for {rows.length.toLocaleString()} of {counts.traced.toLocaleString()} rows</span>
            )}
            {rows.length === 0 && <Badge variant="warning">Never fired</Badge>}
          </div>
        )}
        {(view.conditions.length > 0 || view.actions.length > 0 || ors.length > 0) && (
          <details className="rs-panel__logic">
            <summary>Conditions and actions</summary>
            {view.conditions.map((c, i) => (
              <div key={`c${i}`} className="rs-panel__line"><span className="rs-panel__lead">{i === 0 ? 'When' : 'and'}</span> {c.text || '—'}</div>
            ))}
            {ors.map((o) => (
              <React.Fragment key={`o${o.sequence}`}>
                {o.conditions.map((c, i) => (
                  <div key={i} className="rs-panel__line"><span className="rs-panel__lead">{i === 0 ? `or (${o.name})` : 'and'}</span> {c.text || '—'}</div>
                ))}
              </React.Fragment>
            ))}
            {view.actions.map((a, i) => (
              <div key={`a${i}`} className="rs-panel__line"><span className="rs-panel__lead">{i === 0 ? 'Then' : 'and'}</span> {a.text || '—'}</div>
            ))}
          </details>
        )}
      </li>
    );
  };

  return (
    <section className="rs-panel" aria-labelledby={headingId}>
      <div className="rs-panel__head">
        <h3 className="rs-panel__title" id={headingId} ref={headingRef} tabIndex={-1}>
          Inside {label}
        </h3>
        {revision && <Badge variant="default">Rule set revision {revision}</Badge>}
        <span className="rs-panel__spacer" />
        <label className="rs-panel__follow">
          <input type="checkbox" checked={follow} onChange={(e) => onFollow(e.target.checked)} />
          Follow the player
        </label>
        {onShowDetails && (
          <Button variant="tertiary" size="small" onClick={onShowDetails}>
            Node details
          </Button>
        )}
        <Button variant="tertiary" size="small" onClick={close}>
          Close
        </Button>
      </div>

      {counts && (
        <p className="rs-panel__summary">
          {counts.reached.toLocaleString()} row{counts.reached === 1 ? '' : 's'} reached this step
          {counts.traced < counts.reached ? `; ${counts.traced.toLocaleString()} of them with a rule set row in the trace` : ''}
          {counts.traced > 0 ? `; no rule fired for ${counts.noneFired.toLocaleString()}.` : '.'}{' '}
          {onShowRecords && counts.reached > 0 && (
            <button type="button" className="trace-pop__link" onClick={() => onShowRecords({ kind: 'node', nodeId })}>
              List these rows
            </button>
          )}
        </p>
      )}

      {played && playedFired && (
        <p className="rs-panel__played" role="status">
          {!playedFired.reached
            ? `${played.label} did not reach this step.`
            : !playedFired.traced
              ? `The trace of ${played.label} has no rule set row here, so which rules fired is not known.`
              : playedFired.rows.length === 0
                ? `${played.label}: no rule fired here.`
                : `${played.label}: ${playedFired.rows.map((r) => r.id).join(', ')} fired here, in that order.`}
          {playedFired.values.length > 0 && (
            <> Watched values after it: {playedFired.values.map((v) => `${v.id} = ${rowValueText(v)}`).join(', ')}.</>
          )}
        </p>
      )}

      {!bundle && !failed && <Loading size="small" message="Reading the rules of the rule set…" />}
      {failed && (
        <p className="trace-pop__muted">
          The rules of this rule set version could not be read; what fired is still in the player and in the rows lists.
        </p>
      )}

      {bundle && (
        <>
          <ol className="rs-panel__chains" aria-label="Rules in the order they are run">
            {chains.map((chain, i) => (
              <li key={i} className={chain.length > 1 ? 'rs-panel__chain rs-panel__chain--multi' : 'rs-panel__chain'}>
                {chain.length > 1 && <span className="rs-panel__chain-title">IF / ELSE IF chain: at most one of these fires</span>}
                <ol className="rs-panel__rules">{chain.map(renderRule)}</ol>
              </li>
            ))}
          </ol>
          {unknownFired.length > 0 && (
            <p className="trace-pop__muted">
              <strong>Note:</strong> the trace names rules this version does not have: {unknownFired.join(', ')}. They were
              renamed or removed, or another version ran.
            </p>
          )}
        </>
      )}

      <p className="rs-panel__foot">
        Fired comes from the trace. The order, the chains and the conditions and actions are this rule set
        version&rsquo;s metadata. &ldquo;Did not fire&rdquo; means the trace has no row for the rule: its conditions
        were not met, or it was not reached. The trace does not say which.
        {onOpenInside && (
          <>
            {' '}
            <button type="button" className="trace-pop__link" onClick={() => onOpenInside(ruleSetId)}>
              Show the chains as a Sankey (Inside a rule set)
            </button>
          </>
        )}
      </p>
    </section>
  );
};

export default RuleSetPanel;
