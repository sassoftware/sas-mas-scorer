// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../common';
import type { RuleSetBundle } from '../../api/rulesets';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import type { FlowGraph } from '../../utils/trace/replay';
import { isTraceVariableName } from '../../utils/trace/contract';
import TraceSankey from './TraceSankey';
import TraceFunnel from './TraceFunnel';
import TraceCoverage from './TraceCoverage';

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
  /** The decision revision the records ran on, e.g. "3.1". */
  revision: string;
  onShowRecords: (selection: RecordSelection) => void;
  onJumpToNode: (nodeId: string) => void;
  /** Leaves out the Sankey tab, where the Sankey is a view of its own (the batch results). */
  hideSankey?: boolean;
  /** Asks for the Sankey tab on "Inside a rule set" for this rule set; a new seq asks again. */
  sankeyFocus?: { ruleSetId: string; seq: number } | null;
}

const pct = (n: number, total: number): string =>
  total > 0 ? `${n === total ? 100 : Math.min(99.9, Math.round((n / total) * 1000) / 10)}%` : '0%';

/** Distinct paths listed at first, and added per "Show more". */
const PATHS_PAGE = 50;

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
 * Memoised: it stays mounted, hidden, while the player steps through a row.
 */
export const TracePopulation = React.memo<TracePopulationProps>(function TracePopulation({ batch, aggregate, graph, bundles, ruleSets, revision, onShowRecords, onJumpToNode, hideSankey = false, sankeyFocus = null }) {
  const tabs = hideSankey ? TABS.filter((t) => t.id !== 'sankey') : TABS;
  const outcomeId = useId();
  const tabsId = useId();
  const [tab, setTab] = useState<PopulationTab>('summary');
  useEffect(() => {
    if (!sankeyFocus || hideSankey) return;
    setTab('sankey');
    document.getElementById(`${tabsId}-sankey`)?.focus();
  }, [sankeyFocus, hideSankey, tabsId]);
  const total = aggregate.total;
  const failed = useMemo(() => batch.records.filter((r) => !r.outputs).length, [batch]);

  const outcomeChoices = useMemo(() => outcomeChoicesOf(batch), [batch]);
  const outcomeNames = useMemo(() => outcomeChoices.map(([n]) => n), [outcomeChoices]);
  const pick = (s: { title: string; records: number[]; nodeId: string | null }) => onShowRecords({ kind: 'records', ...s });
  const [outcome, setOutcome] = useState<string | null>(null);
  const shownOutcome = outcome ?? outcomeChoices[0]?.[0] ?? null;
  const outcomeCounts = outcomeChoices.find(([n]) => n === shownOutcome)?.[1];

  const maxPath = aggregate.paths[0]?.records.length ?? 1;
  const [shownPaths, setShownPaths] = useState(PATHS_PAGE);
  useEffect(() => setShownPaths(PATHS_PAGE), [aggregate]);
  const morePaths = aggregate.paths.length - shownPaths;
  const pathListRef = useRef<HTMLOListElement>(null);
  // The last "Show more" removes the button: the focus goes to the first path it added.
  const focusPathRef = useRef<number | null>(null);
  useEffect(() => {
    if (focusPathRef.current === null) return;
    pathListRef.current?.children[focusPathRef.current]?.querySelector('button')?.focus();
    focusPathRef.current = null;
  }, [shownPaths]);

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

      <div className="segtree-tabs trace-pop__tabs" role="tablist" aria-label="Summary of the records">
        {tabs.map((t) => (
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
              const i = tabs.findIndex((x) => x.id === tab);
              const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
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
            focus={sankeyFocus}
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
              <ol className="trace-pop__bars" ref={pathListRef}>
                {aggregate.paths.slice(0, shownPaths).map((p, i) => (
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
              {morePaths > 0 && (
                <Button
                  variant="tertiary"
                  size="small"
                  onClick={() => {
                    if (morePaths <= PATHS_PAGE) focusPathRef.current = shownPaths;
                    setShownPaths(shownPaths + PATHS_PAGE);
                  }}
                >
                  Show {Math.min(PATHS_PAGE, morePaths)} more of {morePaths.toLocaleString()}
                </Button>
              )}
            </section>

            <TraceCoverage
              batch={batch}
              aggregate={aggregate}
              graph={graph}
              ruleSets={ruleSets}
              revision={revision}
              onShowRecords={onShowRecords}
              onJumpToNode={onJumpToNode}
            />
          </div>
        )}
      </div>
      <p className="trace-pop__hint">
        On the diagram, each link is as wide as the rows that took it. Select a node or a link to list its rows;
        select a row's ▶ number to play it.
      </p>
      <div>
        <Button variant="tertiary" size="small" onClick={() => onShowRecords({ kind: 'path', index: -1 })}>
          All traced rows
        </Button>
      </div>
    </div>
  );
});

export default TracePopulation;
