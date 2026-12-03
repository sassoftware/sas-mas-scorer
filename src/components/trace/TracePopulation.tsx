// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useId, useMemo, useState } from 'react';
import { Button } from '../common';
import type { RuleSetBundle } from '../../api/rulesets';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import { ruleFireKey } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import type { FlowGraph } from '../../utils/trace/replay';
import { isTraceVariableName } from '../../utils/trace/contract';
import TraceSankey from './TraceSankey';
import TraceFunnel from './TraceFunnel';

/** What a records list is opened for. */
export type RecordSelection =
  | { kind: 'node'; nodeId: string }
  | { kind: 'edge'; edgeId: string }
  | { kind: 'path'; index: number }
  | { kind: 'rule'; key: string }
  | { kind: 'outcome'; variable: string; value: string }
  | { kind: 'untraced' }
  /** Any set of records, e.g. a Sankey node or link, or a funnel step. */
  | { kind: 'records'; title: string; records: number[]; nodeId: string | null };

/** A rule set node of the flow with the rules of the version it uses, for rule coverage. */
export interface RuleSetCoverageInput {
  nodeId: string;
  ruleSetId: string;
  label: string;
  /** Rule names in the version the decision uses; null when it could not be read. */
  rules: string[] | null;
}

interface TracePopulationProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  graph: FlowGraph;
  /** Rule set bundles of the versions the decision uses, by rule set ID. */
  bundles: ReadonlyMap<string, RuleSetBundle>;
  ruleSets: RuleSetCoverageInput[];
  onShowRecords: (selection: RecordSelection) => void;
  onJumpToNode: (nodeId: string) => void;
}

const pct = (n: number, total: number): string =>
  total > 0 ? `${n === total ? 100 : Math.min(99.9, Math.round((n / total) * 1000) / 10)}%` : '0%';

/** Text outputs worth counting by: few distinct values. */
const MAX_OUTCOME_VALUES = 12;

/** The value of an output as counted: text as it is, missing as "(missing)". */
export const outcomeValue = (v: unknown): string =>
  v === null || v === undefined || v === '' ? '(missing)' : typeof v === 'object' ? JSON.stringify(v) : String(v);

/** Outputs that can be counted by value (not the trace's own, few distinct values), with their counts. */
export function outcomeChoicesOf(batch: TraceBatch): Array<[string, Map<string, number>]> {
  const names = new Map<string, Map<string, number>>();
  for (const r of batch.records) {
    for (const o of r.outputs ?? []) {
      if (isTraceVariableName(o.name) || Array.isArray(o.value) || (o.value !== null && typeof o.value === 'object')) continue;
      let counts = names.get(o.name);
      if (!counts) names.set(o.name, (counts = new Map()));
      if (counts.size <= MAX_OUTCOME_VALUES) {
        const v = outcomeValue(o.value);
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
    }
  }
  return [...names.entries()].filter(([, c]) => c.size <= MAX_OUTCOME_VALUES);
}

type PopulationTab = 'summary' | 'sankey' | 'funnel';
const TABS: Array<{ id: PopulationTab; label: string }> = [
  { id: 'summary', label: 'Summary' },
  { id: 'sankey', label: 'Sankey' },
  { id: 'funnel', label: 'Funnel' },
];

/**
 * A batch's traced records at a glance: how many, the outcome counts, the
 * distinct paths and the rules that fired. Every count opens its records.
 */
export const TracePopulation: React.FC<TracePopulationProps> = ({ batch, aggregate, graph, bundles, ruleSets, onShowRecords, onJumpToNode }) => {
  const outcomeId = useId();
  const tabsId = useId();
  const [tab, setTab] = useState<PopulationTab>('summary');
  const total = aggregate.total;
  const failed = batch.records.filter((r) => !r.outputs).length;

  const outcomeChoices = useMemo(() => outcomeChoicesOf(batch), [batch]);
  const outcomeNames = useMemo(() => outcomeChoices.map(([n]) => n), [outcomeChoices]);
  const pick = (s: { title: string; records: number[]; nodeId: string | null }) => onShowRecords({ kind: 'records', ...s });
  const [outcome, setOutcome] = useState<string | null>(null);
  const shownOutcome = outcome ?? outcomeChoices[0]?.[0] ?? null;
  const outcomeCounts = outcomeChoices.find(([n]) => n === shownOutcome)?.[1];

  const coverage = useMemo(
    () =>
      ruleSets.map((rs) => {
        const fired = rs.rules?.filter((r) => aggregate.ruleFires.has(ruleFireKey(rs.ruleSetId, r))) ?? [];
        const never = rs.rules?.filter((r) => !aggregate.ruleFires.has(ruleFireKey(rs.ruleSetId, r))) ?? [];
        return { ...rs, fired, never };
      }),
    [ruleSets, aggregate],
  );
  const rulesTotal = coverage.reduce((n, c) => n + (c.rules?.length ?? 0), 0);
  const rulesFired = coverage.reduce((n, c) => n + c.fired.length, 0);
  const maxPath = aggregate.paths[0]?.records.length ?? 1;

  return (
    <div className="trace-pop">
      <div className="trace-pop__stats">
        <div className="trace-pop__stat">
          <span className="trace-pop__stat-value">{total.toLocaleString()}</span>
          <span className="trace-pop__stat-label">Records</span>
        </div>
        <div className="trace-pop__stat">
          <span className="trace-pop__stat-value">{aggregate.traced.toLocaleString()}</span>
          <span className="trace-pop__stat-label">Traced</span>
        </div>
        <div className="trace-pop__stat">
          <span className="trace-pop__stat-value">{aggregate.paths.length.toLocaleString()}</span>
          <span className="trace-pop__stat-label">Distinct paths</span>
        </div>
        {aggregate.untraced.length > 0 && (
          <button type="button" className="trace-pop__stat trace-pop__stat--button" onClick={() => onShowRecords({ kind: 'untraced' })}>
            <span className="trace-pop__stat-value">{aggregate.untraced.length.toLocaleString()}</span>
            <span className="trace-pop__stat-label">
              Without a trace{failed > 0 ? ` (${failed.toLocaleString()} failed)` : ''}
            </span>
          </button>
        )}
      </div>

      <div className="segtree-tabs trace-pop__tabs" role="tablist" aria-label="Records view">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${tabsId}-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`${tabsId}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            className={`segtree-tabs__tab${tab === t.id ? ' segtree-tabs__tab--on' : ''}`}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              const i = TABS.findIndex((x) => x.id === tab);
              const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
              setTab(next.id);
              document.getElementById(`${tabsId}-${next.id}`)?.focus();
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="trace-pop__panel">
        {tab === 'sankey' && (
          <TraceSankey
            batch={batch}
            aggregate={aggregate}
            graph={graph}
            bundles={bundles}
            ruleSets={ruleSets}
            outcomes={outcomeNames}
            onSelect={pick}
          />
        )}
        {tab === 'funnel' && (
          <TraceFunnel batch={batch} aggregate={aggregate} graph={graph} bundles={bundles} outcomes={outcomeChoices} onSelect={pick} />
        )}
        {tab === 'summary' && outcomeChoices.length > 0 && shownOutcome && outcomeCounts && (
          <section className="trace-pop__card" aria-labelledby={`${outcomeId}-h`}>
            <div className="trace-pop__card-head">
              <h3 id={`${outcomeId}-h`}>Outcomes</h3>
              <label className="trace-pop__field">
                <span>Count by</span>
                <select className="sas-input" value={shownOutcome} onChange={(e) => setOutcome(e.target.value)}>
                  {outcomeChoices.map(([name]) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="trace-pop__chips">
              {[...outcomeCounts.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([value, n]) => (
                  <button
                    key={value}
                    type="button"
                    className="trace-pop__chip"
                    onClick={() => onShowRecords({ kind: 'outcome', variable: shownOutcome, value })}
                  >
                    <span className="trace-pop__chip-label">{value}</span>
                    <span className="trace-pop__chip-count">
                      {n.toLocaleString()} · {pct(n, total)}
                    </span>
                  </button>
                ))}
            </div>
          </section>
        )}

        {tab === 'summary' && (
          <div className="trace-pop__grid">
            <section className="trace-pop__card" aria-label="Distinct paths">
              <div className="trace-pop__card-head">
                <h3>Distinct paths</h3>
                <span className="trace-pop__muted">{aggregate.paths.length.toLocaleString()}</span>
              </div>
              <ol className="trace-pop__bars">
                {aggregate.paths.map((p, i) => (
                  <li key={p.signature}>
                    <button type="button" className="trace-pop__bar" onClick={() => onShowRecords({ kind: 'path', index: i })}>
                      <span className="trace-pop__bar-label">{p.label}</span>
                      <span className="trace-pop__bar-value">
                        {p.records.length.toLocaleString()} · {pct(p.records.length, aggregate.traced)}
                      </span>
                      <span className="trace-pop__bar-track" aria-hidden="true">
                        <span className="trace-pop__bar-fill" style={{ width: `${(p.records.length / maxPath) * 100}%` }} />
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>

            <section className="trace-pop__card" aria-label="Rule coverage">
              <div className="trace-pop__card-head">
                <h3>Rule coverage</h3>
                {rulesTotal > 0 && (
                  <span className="sas-badge sas-badge--info">
                    {rulesFired} of {rulesTotal} fired
                  </span>
                )}
              </div>
              {coverage.length === 0 && <p className="trace-pop__muted">The flow has no rule sets.</p>}
              {coverage.map((c) => (
                <div key={c.nodeId} className="trace-pop__ruleset">
                  <h4>
                    <button type="button" className="trace-pop__link" onClick={() => onJumpToNode(c.nodeId)}>
                      {c.label}
                    </button>
                    {c.rules ? (
                      <span className="trace-pop__muted">
                        {' '}
                        {c.fired.length} of {c.rules.length} fired
                      </span>
                    ) : (
                      <span className="trace-pop__muted"> rules could not be read</span>
                    )}
                  </h4>
                  {c.rules && c.rules.length > 0 && (
                    <ul className="trace-pop__rules">
                      {c.rules.map((r) => {
                        const fire = aggregate.ruleFires.get(ruleFireKey(c.ruleSetId, r));
                        return (
                          <li key={r}>
                            {fire ? (
                              <button
                                type="button"
                                className="trace-pop__link"
                                onClick={() => onShowRecords({ kind: 'rule', key: ruleFireKey(c.ruleSetId, r) })}
                              >
                                {r}
                              </button>
                            ) : (
                              <span>{r}</span>
                            )}{' '}
                            {fire ? (
                              <span className="trace-pop__muted">{fire.records.length.toLocaleString()}</span>
                            ) : (
                              <span className="sas-badge sas-badge--warning">Never fired</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ))}
              {rulesTotal > rulesFired && (
                <p className="trace-pop__muted">
                  Never fired means untested by these records, which is not the same as unreachable.
                </p>
              )}
            </section>
          </div>
        )}
      </div>
      <p className="trace-pop__hint">
        On the diagram below, each edge is as wide as the records that took it. Select a node or an edge to see its
        records; select a record to play it.
      </p>
      <div>
        <Button variant="tertiary" size="small" onClick={() => onShowRecords({ kind: 'path', index: -1 })}>
          All traced records
        </Button>
      </div>
    </div>
  );
};

export default TracePopulation;
