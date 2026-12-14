// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useId, useMemo, useState } from 'react';
import { Button } from '../common';
import { ruleFireKey, type TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import type { FlowGraph } from '../../utils/trace/replay';
import {
  coverageCsv, coverageMarkdown, coverageReport, passes, percent, readPassMark, saveCoverageSummary, writePassMark,
  type RuleSetCoverageSource,
} from '../../utils/trace/ruleCoverage';
import { saveTextFile, safeFilename } from '../../utils/download';
import type { RecordSelection } from './TracePopulation';

interface TraceCoverageProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  graph: FlowGraph;
  ruleSets: RuleSetCoverageSource[];
  /** The decision revision the records ran on, e.g. "3.1". */
  revision: string;
  onShowRecords: (selection: RecordSelection) => void;
  onJumpToNode: (nodeId: string) => void;
}

/**
 * Which rules fired and which branch arms were taken across the records,
 * with a pass mark per decision and exports. Never fired is not the same
 * as cannot fire.
 */
export const TraceCoverage: React.FC<TraceCoverageProps> = ({ batch, aggregate, graph, ruleSets, revision, onShowRecords, onJumpToNode }) => {
  const markId = useId();
  const report = useMemo(() => coverageReport(graph, aggregate, ruleSets), [graph, aggregate, ruleSets]);
  const [mark, setMark] = useState<number | null>(() => readPassMark(batch.decisionId));
  const [markText, setMarkText] = useState(mark === null ? '' : String(mark));
  const rulesKnown = ruleSets.every((r) => r.rules !== null);

  // The latest figures for the Test Coverage page, once the rules are read.
  useEffect(() => {
    if (!rulesKnown || ruleSets.length === 0) return;
    saveCoverageSummary(batch.decisionId, {
      rulesFired: report.rulesFired,
      rulesTotal: report.rulesTotal,
      armsTaken: report.armsTaken,
      armsTotal: report.armsTotal,
      records: report.records,
      source: batch.source,
      revision,
      at: batch.at,
    });
  }, [report, rulesKnown, ruleSets.length, batch, revision]);

  const applyMark = (text: string) => {
    setMarkText(text);
    const n = text.trim() === '' ? null : Number(text);
    if (n === null || (Number.isFinite(n) && n >= 0 && n <= 100)) {
      setMark(n);
      writePassMark(batch.decisionId, n);
    }
  };
  const markInvalid = markText.trim() !== '' && !(Number(markText) >= 0 && Number(markText) <= 100);
  const title = `${batch.moduleName}, revision ${revision}, ${batch.source}`;
  const exportAs = (kind: 'csv' | 'md') =>
    kind === 'csv'
      ? saveTextFile(coverageCsv(report), `${safeFilename(`${batch.moduleName}-rule-coverage`)}.csv`, 'text/csv;charset=utf-8')
      : saveTextFile(coverageMarkdown(report, title, mark), `${safeFilename(`${batch.moduleName}-rule-coverage`)}.md`, 'text/markdown;charset=utf-8');

  return (
    <section className="trace-pop__card" aria-label="Rule coverage">
      <div className="trace-pop__card-head">
        <h3>Rule coverage</h3>
        {mark !== null && (report.rulesTotal > 0 || report.armsTotal > 0) && (
          <span className={`sas-badge ${passes(report, mark) ? 'sas-badge--success' : 'sas-badge--error'}`}>
            {passes(report, mark) ? '✓ Pass' : '✕ Fail'} at {mark}%
          </span>
        )}
      </div>
      <dl className="trace-cov__figures">
        <div>
          <dt>Rules fired</dt>
          <dd>
            {report.rulesFired} of {report.rulesTotal} <span className="trace-pop__muted">({percent(report.rulesFired, report.rulesTotal)}%)</span>
          </dd>
        </div>
        <div>
          <dt>Branch arms taken</dt>
          <dd>
            {report.armsTotal > 0 ? (
              <>
                {report.armsTaken} of {report.armsTotal} <span className="trace-pop__muted">({percent(report.armsTaken, report.armsTotal)}%)</span>
              </>
            ) : (
              <span className="trace-pop__muted">none counted</span>
            )}
          </dd>
        </div>
      </dl>
      <div className="trace-cov__tools">
        <label className="trace-pop__field" htmlFor={markId}>
          <span>Pass mark</span>
          <input
            id={markId}
            className="sas-input trace-cov__mark"
            inputMode="numeric"
            value={markText}
            placeholder="none"
            aria-invalid={markInvalid}
            aria-describedby={`${markId}-hint`}
            onChange={(e) => applyMark(e.target.value)}
          />
          <span>%</span>
        </label>
        <Button variant="tertiary" size="small" onClick={() => exportAs('csv')}>
          Export CSV
        </Button>
        <Button variant="tertiary" size="small" onClick={() => exportAs('md')}>
          Export Markdown
        </Button>
      </div>
      <p id={`${markId}-hint`} className={markInvalid ? 'trace-cov__error' : 'trace-pop__muted'}>
        {markInvalid
          ? 'Enter a whole number from 0 to 100.'
          : 'Both figures must reach the pass mark. The mark is kept for this decision in this browser.'}
      </p>
      {report.untracedBranches > 0 && (
        <p className="trace-pop__muted">
          {report.untracedBranches === 1 ? '1 branch is' : `${report.untracedBranches} branches are`} not counted: the
          trace has no branch row for {report.untracedBranches === 1 ? 'it' : 'them'}, or the paths stop before reaching{' '}
          {report.untracedBranches === 1 ? 'it' : 'them'}. Trace at the Branches level or higher, with a marker on each
          arm, to count them.
        </p>
      )}

      {report.ruleSets.length === 0 && <p className="trace-pop__muted">The flow has no rule sets.</p>}
      {report.ruleSets.map((c) => (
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

      {report.branches.some((b) => b.traced && b.reached > 0) && (
        <>
          <h4 className="trace-cov__subhead">Branches</h4>
          {report.branches
            .filter((b) => b.traced && b.reached > 0)
            .map((b) => (
              <div key={b.nodeId} className="trace-pop__ruleset">
                <h4>
                  <button type="button" className="trace-pop__link" onClick={() => onJumpToNode(b.nodeId)}>
                    {b.label}
                  </button>
                  <span className="trace-pop__muted">
                    {' '}
                    {b.arms.filter((a) => a.records > 0).length} of {b.arms.length} taken
                  </span>
                </h4>
                <ul className="trace-pop__rules">
                  {b.arms.map((a) => (
                    <li key={a.edgeId}>
                      {a.records > 0 ? (
                        <button type="button" className="trace-pop__link" onClick={() => onShowRecords({ kind: 'edge', edgeId: a.edgeId })}>
                          {a.label}
                        </button>
                      ) : (
                        <span>{a.label}</span>
                      )}{' '}
                      {a.records > 0 ? (
                        <span className="trace-pop__muted">{a.records.toLocaleString()}</span>
                      ) : (
                        <span className="sas-badge sas-badge--warning">Not taken</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        </>
      )}
      {(report.rulesTotal > report.rulesFired || report.armsTotal > report.armsTaken) && (
        <p className="trace-pop__muted">Never fired and not taken mean untested by these records, which is not the same as unreachable.</p>
      )}
    </section>
  );
};

export default TraceCoverage;
