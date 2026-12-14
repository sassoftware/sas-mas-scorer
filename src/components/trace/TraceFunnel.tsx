// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useId, useMemo, useState } from 'react';
import type { RuleSetBundle } from '../../api/rulesets';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import type { FlowGraph } from '../../utils/trace/replay';
import { ruleIndexLookup, ruleLookup } from '../../utils/trace/decider';
import { buildFunnel } from '../../utils/trace/funnel';
import type { SankeySelection } from './SankeyDiagram';
import { outcomeValue } from './TracePopulation';

interface TraceFunnelProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  graph: FlowGraph;
  bundles: ReadonlyMap<string, RuleSetBundle>;
  /** Outputs and their values, as the Outcomes card counts them. */
  outcomes: Array<[string, Map<string, number>]>;
  onSelect: (selection: SankeySelection) => void;
}

const pct = (n: number, total: number): string =>
  total > 0 ? `${n === total ? 100 : Math.min(99.9, Math.round((n / total) * 1000) / 10)}%` : '0%';

/** Values that usually mean "out", to start with. */
const OUT_WORDS = /decline|reject|deny|denied|refer|fail|stop|block|no\b/i;

/**
 * How many records each rule took out, in the order the rules run: suits
 * knock-out policy rules. "Out" is a value of an output the user picks.
 */
export const TraceFunnel: React.FC<TraceFunnelProps> = ({ batch, aggregate, graph, bundles, outcomes, onSelect }) => {
  const id = useId();
  const [variable, setVariable] = useState<string | null>(null);
  const [value, setValue] = useState<string | null>(null);
  const [mode, setMode] = useState<'first' | 'every'>('first');

  const shownVariable = variable && outcomes.some(([n]) => n === variable) ? variable : (outcomes[0]?.[0] ?? null);
  const values = useMemo(
    () => [...(outcomes.find(([n]) => n === shownVariable)?.[1].entries() ?? [])].sort((a, b) => b[1] - a[1]).map(([v]) => v),
    [outcomes, shownVariable],
  );
  const shownValue = value && values.includes(value) ? value : (values.find((v) => OUT_WORDS.test(v)) ?? values[1] ?? values[0] ?? null);

  const funnel = useMemo(() => {
    if (!shownVariable || shownValue === null) return null;
    const out = batch.records.map((r) => outcomeValue(r.outputs?.find((o) => o.name === shownVariable)?.value));
    return buildFunnel(aggregate, graph, shownVariable, shownValue, (i) => out[i], ruleLookup(bundles), mode, ruleIndexLookup(bundles));
  }, [batch, aggregate, graph, bundles, shownVariable, shownValue, mode]);

  if (outcomes.length === 0) {
    return <p className="trace-pop__muted">The funnel needs an output with few values, such as a decision; the records have none.</p>;
  }

  const removed = funnel ? funnel.total - funnel.passed.length : 0;
  return (
    <div className="trace-view">
      <div className="trace-view__controls">
        <label className="trace-pop__field">
          <span>Output</span>
          <select className="sas-input" value={shownVariable ?? ''} onChange={(e) => { setVariable(e.target.value); setValue(null); }}>
            {outcomes.map(([n]) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="trace-pop__field">
          <span>Out means</span>
          <select className="sas-input" value={shownValue ?? ''} onChange={(e) => setValue(e.target.value)}>
            {values.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="trace-view__radios">
          <legend>Credit</legend>
          <label>
            <input type="radio" name={`${id}-mode`} checked={mode === 'first'} onChange={() => setMode('first')} /> First rule that took it out
          </label>
          <label>
            <input type="radio" name={`${id}-mode`} checked={mode === 'every'} onChange={() => setMode('every')} /> Every rule that would have
          </label>
        </fieldset>
      </div>
      {funnel && (
        <>
          <p className="trace-pop__muted">
            {mode === 'first'
              ? `Each record that ended ${shownVariable} = ${shownValue} is counted once, at the first fired rule that sets that value. `
              : `A record counts at every fired rule that sets ${shownVariable} = ${shownValue}, so the bars add up to more than the records taken out. `}
            Rules are read from the rule set versions the decision uses; only rules the trace says fired are counted.
          </p>
          <ol className="trace-funnel" aria-label={`Funnel: ${shownVariable} = ${shownValue}`}>
            <li className="trace-funnel__row trace-funnel__row--top">
              <span className="trace-funnel__label">Traced records</span>
              <span className="trace-funnel__track" aria-hidden="true">
                <span className="trace-funnel__in" style={{ width: '100%' }} />
              </span>
              <span className="trace-funnel__count">{funnel.total.toLocaleString()}</span>
            </li>
            {funnel.steps.map((s) => {
              return (
                <li key={s.key} className="trace-funnel__row">
                  <button
                    type="button"
                    className="trace-funnel__button"
                    onClick={() => onSelect({ title: `Taken out by ${s.rule} in ${s.ruleSet}`, records: s.records, nodeId: s.nodeId })}
                    aria-label={`${s.label}, rule ${s.rule} in ${s.ruleSet}: took out ${s.records.length.toLocaleString()} records, ${pct(s.records.length, funnel.total)}. Show records.`}
                  >
                    <span className="trace-funnel__label">
                      <span className="trace-funnel__reason">{s.label}</span>
                      <span className="trace-pop__muted">
                        {s.rule} · {s.ruleSet}
                      </span>
                    </span>
                    <span className="trace-funnel__track" aria-hidden="true">
                      {mode === 'first' && (
                        <span className="trace-funnel__in" style={{ width: `${(s.remaining / Math.max(1, funnel.total)) * 100}%` }} />
                      )}
                      <span className="trace-funnel__out" style={{ width: `${(s.records.length / Math.max(1, funnel.total)) * 100}%` }} />
                    </span>
                    <span className="trace-funnel__count">
                      −{s.records.length.toLocaleString()} · {pct(s.records.length, funnel.total)}
                    </span>
                  </button>
                </li>
              );
            })}
            {funnel.unexplained.length > 0 && (
              <li className="trace-funnel__row">
                <button
                  type="button"
                  className="trace-funnel__button"
                  onClick={() => onSelect({ title: `${shownVariable} = ${shownValue}, rule not known`, records: funnel.unexplained, nodeId: null })}
                >
                  <span className="trace-funnel__label">
                    <span className="trace-funnel__reason">Out, but no fired rule is known to set it</span>
                    <span className="trace-pop__muted">a code file, a model, a complex action or an untraced rule set</span>
                  </span>
                  <span className="trace-funnel__track" aria-hidden="true">
                    <span className="trace-funnel__out trace-funnel__out--unknown" style={{ width: `${(funnel.unexplained.length / Math.max(1, funnel.total)) * 100}%` }} />
                  </span>
                  <span className="trace-funnel__count">
                    −{funnel.unexplained.length.toLocaleString()} · {pct(funnel.unexplained.length, funnel.total)}
                  </span>
                </button>
              </li>
            )}
            <li className="trace-funnel__row trace-funnel__row--bottom">
              <button
                type="button"
                className="trace-funnel__button"
                onClick={() => onSelect({ title: `Not ${shownVariable} = ${shownValue}`, records: funnel.passed, nodeId: null })}
              >
                <span className="trace-funnel__label">
                  <span className="trace-funnel__reason">Left in</span>
                  <span className="trace-pop__muted">
                    {shownVariable} is not {shownValue}
                  </span>
                </span>
                <span className="trace-funnel__track" aria-hidden="true">
                  <span className="trace-funnel__in" style={{ width: `${(funnel.passed.length / Math.max(1, funnel.total)) * 100}%` }} />
                </span>
                <span className="trace-funnel__count">
                  {funnel.passed.length.toLocaleString()} · {pct(funnel.passed.length, funnel.total)}
                </span>
              </button>
            </li>
          </ol>
          {removed === 0 && <p className="trace-pop__muted">No traced record ended with {shownVariable} = {shownValue}.</p>}
        </>
      )}
    </div>
  );
};

export default TraceFunnel;
