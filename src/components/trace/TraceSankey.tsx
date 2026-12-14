// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useId, useMemo, useState } from 'react';
import type { RuleSetBundle } from '../../api/rulesets';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import type { FlowGraph } from '../../utils/trace/replay';
import { ruleLookup } from '../../utils/trace/decider';
import {
  collapseStretches, decisionPaths, insideRuleSet, reasonsFlow, ruleSetFlow, sankeyCsv, sankeyMarkdown, variableJourney,
  watchedVariables, type SankeyModel,
} from '../../utils/trace/sankey';
import { saveTextFile, safeFilename } from '../../utils/download';
import { Button } from '../common';
import SankeyDiagram, { type SankeyHighlight, type SankeySelection } from './SankeyDiagram';
import { outcomeValue, type RuleSetCoverageInput } from './TracePopulation';

type View = 'rulesets' | 'inside' | 'reasons' | 'paths' | 'journey';

const VIEWS: Array<{ id: View; label: string; hint: string }> = [
  { id: 'rulesets', label: 'Rule set flow', hint: 'The rule sets each record reached, in order, ending in the chosen output.' },
  { id: 'inside', label: 'Inside a rule set', hint: 'One column per IF chain of the rule set: the rule that fired in it, or none.' },
  { id: 'reasons', label: 'Reasons', hint: 'The rule set flow, with each outcome split by the rule that decided it.' },
  { id: 'paths', label: 'Decision paths', hint: 'Every node the records passed, Start to End, by position in the flow.' },
  { id: 'journey', label: 'Variable journey', hint: "A watched variable's value after each step that set it." },
];

interface TraceSankeyProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  graph: FlowGraph;
  bundles: ReadonlyMap<string, RuleSetBundle>;
  ruleSets: RuleSetCoverageInput[];
  /** Outputs the records can be counted by. */
  outcomes: string[];
  onSelect: (selection: SankeySelection) => void;
  /** A record being played: its way through the view is drawn. */
  highlight?: SankeyHighlight | null;
  /** Asks for "Inside a rule set" on this rule set (from a rule set's panel); a new seq asks again. */
  focus?: { ruleSetId: string; seq: number } | null;
}

/** The Sankey views of a traced batch, with the choices each one needs. */
export const TraceSankey: React.FC<TraceSankeyProps> = ({ batch, aggregate, graph, bundles, ruleSets, outcomes, onSelect, highlight, focus }) => {
  const id = useId();
  const [view, setView] = useState<View>('rulesets');
  const [outcome, setOutcome] = useState<string | null>(null);
  const [ruleSet, setRuleSet] = useState<string | null>(null);
  const [variable, setVariable] = useState<string | null>(null);
  const [everyStep, setEveryStep] = useState(false);
  useEffect(() => {
    if (!focus) return;
    setView('inside');
    setRuleSet(focus.ruleSetId);
  }, [focus]);

  const watched = useMemo(() => watchedVariables(aggregate), [aggregate]);
  const shownOutcome = outcome && outcomes.includes(outcome) ? outcome : (outcomes[0] ?? null);
  // Records that passed each rule set with a rule set row: the ones the view can split.
  const passed = useMemo(() => {
    const count = new Map<string, number>();
    for (const visits of aggregate.visitsOf) {
      const seen = new Set<string>();
      for (const v of visits ?? []) if (v.ruleSetId && v.ruleSetTraced) seen.add(v.ruleSetId.toLowerCase());
      for (const k of seen) count.set(k, (count.get(k) ?? 0) + 1);
    }
    return count;
  }, [aggregate]);
  const passedBy = (id: string) => passed.get(id.toLowerCase()) ?? 0;
  const shownRuleSet =
    ruleSets.find((r) => r.ruleSetId === ruleSet) ?? ruleSets.find((r) => passedBy(r.ruleSetId) > 0) ?? ruleSets[0] ?? null;
  const shownVariable = variable && watched.includes(variable) ? variable : (watched[0] ?? null);
  const lookup = useMemo(() => ruleLookup(bundles), [bundles]);

  const outcomeOf = useMemo(() => {
    const values = batch.records.map((r) => outcomeValue(r.outputs?.find((o) => o.name === shownOutcome)?.value));
    return (i: number) => values[i];
  }, [batch, shownOutcome]);

  const model = useMemo<SankeyModel | null>(() => {
    let m: SankeyModel | null = null;
    switch (view) {
      case 'rulesets':
        m = shownOutcome ? ruleSetFlow(aggregate, shownOutcome, outcomeOf) : null;
        break;
      case 'reasons':
        m = shownOutcome ? reasonsFlow(aggregate, shownOutcome, outcomeOf, lookup) : null;
        break;
      case 'inside':
        m = shownRuleSet
          ? insideRuleSet(aggregate, shownRuleSet.ruleSetId, shownRuleSet.label, bundles.get(shownRuleSet.ruleSetId)?.rules ?? null)
          : null;
        break;
      case 'paths':
        m = decisionPaths(aggregate, graph);
        break;
      case 'journey':
        m = shownVariable ? variableJourney(aggregate, graph, shownVariable) : null;
        break;
    }
    return m && !everyStep && (view === 'paths' || view === 'rulesets' || view === 'reasons') ? collapseStretches(m) : m;
  }, [view, aggregate, graph, shownOutcome, outcomeOf, lookup, shownRuleSet, bundles, shownVariable, everyStep]);

  const hint = VIEWS.find((v) => v.id === view)!.hint;
  const needs =
    (view === 'rulesets' || view === 'reasons') && !shownOutcome
      ? 'This view needs an output to end in; the records have none that can be counted by value.'
      : view === 'inside' && !shownRuleSet
        ? 'The flow has no rule sets.'
        : view === 'inside' && shownRuleSet && passedBy(shownRuleSet.ruleSetId) === 0
          ? `No traced record passed ${shownRuleSet.label} with a rule set row: it is not traced, or no record reached it.`
          : view === 'journey' && !shownVariable
            ? 'The traces have no value rows: watch a variable in the decision to follow its values.'
            : null;

  return (
    <div className="trace-view">
      <div className="trace-view__controls">
        <label className="trace-pop__field">
          <span>View</span>
          <select className="sas-input" value={view} onChange={(e) => setView(e.target.value as View)} aria-describedby={`${id}-hint`}>
            {VIEWS.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        {(view === 'rulesets' || view === 'reasons') && outcomes.length > 0 && (
          <label className="trace-pop__field">
            <span>Ending in</span>
            <select className="sas-input" value={shownOutcome ?? ''} onChange={(e) => setOutcome(e.target.value)}>
              {outcomes.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
        )}
        {view === 'inside' && ruleSets.length > 0 && (
          <label className="trace-pop__field">
            <span>Rule set</span>
            <select className="sas-input" value={shownRuleSet?.ruleSetId ?? ''} onChange={(e) => setRuleSet(e.target.value)}>
              {ruleSets.map((r) => (
                <option key={r.nodeId} value={r.ruleSetId}>
                  {r.label} ({passedBy(r.ruleSetId).toLocaleString()} record{passedBy(r.ruleSetId) === 1 ? '' : 's'})
                </option>
              ))}
            </select>
          </label>
        )}
        {view === 'journey' && watched.length > 0 && (
          <label className="trace-pop__field">
            <span>Variable</span>
            <select className="sas-input" value={shownVariable ?? ''} onChange={(e) => setVariable(e.target.value)}>
              {watched.map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </label>
        )}
        {(view === 'paths' || view === 'rulesets' || view === 'reasons') && (
          <label className="trace-view__check">
            <input type="checkbox" checked={everyStep} onChange={(e) => setEveryStep(e.target.checked)} />
            <span>Show every step</span>
          </label>
        )}
      </div>
      <p id={`${id}-hint`} className="trace-pop__muted">
        {hint}
        {!everyStep && (view === 'paths' || view === 'rulesets' || view === 'reasons')
          ? ' Steps every record takes one after the other are shown as one node.'
          : ''}
      </p>
      {needs ? (
        <p className="trace-pop__muted">{needs}</p>
      ) : model ? (
        <>
          <SankeyDiagram model={model} label={VIEWS.find((v) => v.id === view)!.label} onSelect={onSelect} highlight={highlight} />
          {model.links.length > 0 && (
            <div className="trace-view__exports">
              <Button
                variant="tertiary"
                size="small"
                onClick={() =>
                  saveTextFile(
                    sankeyCsv(model),
                    `${safeFilename(`${batch.moduleName}-${VIEWS.find((v) => v.id === view)!.label}`)}.csv`,
                    'text/csv;charset=utf-8',
                  )
                }
              >
                Export links as CSV
              </Button>
              <Button
                variant="tertiary"
                size="small"
                title="A Mermaid sankey-beta diagram, for documents that render Mermaid"
                onClick={() =>
                  saveTextFile(
                    sankeyMarkdown(model, `${VIEWS.find((v) => v.id === view)!.label}: ${batch.moduleName}, ${batch.source}`),
                    `${safeFilename(`${batch.moduleName}-${VIEWS.find((v) => v.id === view)!.label}`)}.md`,
                    'text/markdown;charset=utf-8',
                  )
                }
              >
                Export Markdown (Mermaid)
              </Button>
            </div>
          )}
          {model.notes.map((n) => (
            <p key={n} className="trace-pop__muted">
              {n}
            </p>
          ))}
        </>
      ) : null}
    </div>
  );
};

export default TraceSankey;
