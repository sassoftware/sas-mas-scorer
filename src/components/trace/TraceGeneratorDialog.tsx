// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Alert, Badge, Button, Loading, Modal } from '../common';
import {
  generateTrace,
  prepareTrace,
  type GenerateResult,
  type RuleSetPlan,
  type TracePreparation,
} from '../../api/traceGenerator';
import {
  ADD_ROW_RULE_SET_NAME,
  MAX_REASON_LENGTH,
  MAX_WATCHED,
  SHARED_FOLDER_PATH,
  armKey,
  eligibleValuePlans,
  ruleSetValuePlans,
  traceStepCount,
  unmarkedArmIndex,
  type ArmInfo,
  type RuleTraceChoice,
  type TraceLevel,
  VALUES_RULE_NAME,
} from '../../utils/trace/generator';

interface TraceGeneratorDialogProps {
  decisionId: string;
  decisionName: string;
  onClose: () => void;
  /** Called after the decision was written, to show it again. */
  onDone: () => void;
}

type Mode = 'current' | 'minor' | 'major';
type Phase = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready' } | { kind: 'writing'; step: string } | { kind: 'done'; result: GenerateResult };

const LEVELS: Array<{ value: TraceLevel; label: string; detail: string; recommended?: boolean }> = [
  { value: 1, label: 'Rules', detail: 'the rule sets that ran and the rules that fired. The path can be followed only up to the first branch.' },
  { value: 2, label: 'Branches', detail: 'adds which way each row went at every branch, so the whole path can be followed.', recommended: true },
  { value: 3, label: 'Values', detail: 'adds the value of up to five variables you choose, after each step that writes them.' },
];

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface RuleRowProps {
  ruleSetId: string;
  rule: string;
  variables: RuleSetPlan['variables'];
  choice: RuleTraceChoice | undefined;
  onChange: (ruleSetId: string, rule: string, change: Partial<RuleTraceChoice>) => void;
}

/** The reason and value of one rule. Memoised: each row lists every variable, and typing changes one row. */
const RuleRow = React.memo<RuleRowProps>(function RuleRow({ ruleSetId, rule, variables, choice, onChange }) {
  return (
    <tr>
      <th scope="row">{rule}</th>
      <td>
        <input
          className="sas-input"
          aria-label={`Reason for ${rule}`}
          maxLength={MAX_REASON_LENGTH}
          value={choice?.reason ?? ''}
          onChange={(e) => onChange(ruleSetId, rule, { reason: e.target.value })}
        />
      </td>
      <td>
        <select
          className="sas-input"
          aria-label={`Value shown for ${rule}`}
          value={choice?.figure ?? ''}
          onChange={(e) => {
            const v = variables.find((x) => x.name === e.target.value);
            onChange(ruleSetId, rule, { figure: v?.name ?? null, figureIsText: v ? v.dataType.toLowerCase() === 'string' : false });
          }}
        >
          <option value="">None</option>
          {variables.map((v) => (
            <option key={v.name} value={v.name}>
              {v.name}
            </option>
          ))}
        </select>
      </td>
    </tr>
  );
});

/**
 * Adds decision tracing to a decision in SAS Intelligent Decisioning: the
 * trace start, a trace action in every rule, a marker on every branch arm
 * and value rows for watched variables. Shows what will change and writes
 * nothing until asked; never changes a version without saying which.
 */
export const TraceGeneratorDialog: React.FC<TraceGeneratorDialogProps> = ({ decisionId, decisionName, onClose, onDone }) => {
  const uid = useId();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [prep, setPrep] = useState<TracePreparation | null>(null);
  const [mode, setMode] = useState<Mode>('minor');
  const [level, setLevel] = useState<TraceLevel>(2);
  const [ruleChoices, setRuleChoices] = useState<Map<string, Map<string, RuleTraceChoice>>>(new Map());
  const [armReasons, setArmReasons] = useState<Map<string, string>>(new Map());
  const [watch, setWatch] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    prepareTrace(decisionId)
      .then((p) => {
        if (!active) return;
        setPrep(p);
        setLevel(p.analysis.level ?? 2);
        setRuleChoices(
          new Map(
            p.ruleSets.map((rs) => [
              rs.ruleSetId,
              new Map(rs.rules.filter((r) => !r.traceOnly && !r.orRule).map((r) => [r.name.toLowerCase(), { reason: r.reason ?? '', figure: r.figure }])),
            ]),
          ),
        );
        setArmReasons(new Map(p.analysis.arms.map((a) => [armKey(a.branchStepId, a.ref), a.reason ?? ''])));
        // Keep what is watched today (when it can still be watched).
        setWatch(p.analysis.watched.filter((w) => p.analysis.watchable.some((v) => v.name.toLowerCase() === w.toLowerCase() && v.writers > 0)).slice(0, MAX_WATCHED));
        setPhase({ kind: 'ready' });
      })
      .catch((e) => active && setPhase({ kind: 'error', message: errorText(e) }));
    return () => {
      active = false;
    };
  }, [decisionId]);

  const decision = prep?.decision;
  const now = decision ? `${decision.majorRevision}.${decision.minorRevision}` : '';
  const target =
    !decision ? '' : mode === 'current' ? now : mode === 'minor' ? `${decision.majorRevision}.${decision.minorRevision + 1}` : `${decision.majorRevision + 1}.0`;
  const watchable = useMemo(() => prep?.analysis.watchable.filter((w) => w.writers > 0) ?? [], [prep]);
  const blocked = !!prep && prep.blockers.length > 0;
  // Watched variables the traced rule sets write themselves, in a last rule.
  const inside = useMemo(
    () => (prep && level >= 3 && watch.length > 0 ? eligibleValuePlans(ruleSetValuePlans(prep.decision, watch), prep.ruleSets) : new Map()),
    [prep, level, watch],
  );
  // Per variable, how many of its writers would be traced rule sets writing it themselves
  // if it were watched (counted as if alone, so unticked boxes say it too).
  const insideWriters = useMemo(() => {
    const out = new Map<string, number>();
    if (!prep) return out;
    for (const w of watchable) {
      const plans = eligibleValuePlans(ruleSetValuePlans(prep.decision, [w.name]), prep.ruleSets);
      out.set(w.name, w.ruleSetWriters.filter((id) => plans.has(id)).length);
    }
    return out;
  }, [prep, watchable]);
  // The arm of each branch left without a marker, with the reasons as they stand.
  const unmarked = useMemo(() => {
    const out = new Set<string>();
    if (!prep) return out;
    const branches = new Map<string, ArmInfo[]>();
    for (const a of prep.analysis.arms) (branches.get(a.branchStepId) ?? branches.set(a.branchStepId, []).get(a.branchStepId)!).push(a);
    for (const arms of branches.values()) {
      const i = unmarkedArmIndex(arms, (a) => armReasons.get(armKey(a.branchStepId, a.ref)) ?? a.reason ?? '');
      if (i >= 0) out.add(armKey(arms[i].branchStepId, arms[i].ref));
    }
    return out;
  }, [prep, armReasons]);
  const writing = phase.kind === 'writing';

  const setRule = useCallback((ruleSetId: string, rule: string, change: Partial<RuleTraceChoice>) =>
    setRuleChoices((prev) => {
      const next = new Map(prev);
      const inner = new Map(next.get(ruleSetId) ?? []);
      inner.set(rule.toLowerCase(), { ...(inner.get(rule.toLowerCase()) ?? { reason: '', figure: null }), ...change });
      next.set(ruleSetId, inner);
      return next;
    }), []);

  const run = async () => {
    if (!prep) return;
    setPhase({ kind: 'writing', step: 'Starting' });
    try {
      const result = await generateTrace({
        decisionId,
        mode,
        options: { level, armReasons, watch },
        armOrder: prep.analysis.arms.map((a) => armKey(a.branchStepId, a.ref)),
        ruleChoices,
        ruleSets: prep.ruleSets,
        onProgress: (step) => setPhase({ kind: 'writing', step }),
      });
      setPhase({ kind: 'done', result });
      onDone();
    } catch (e) {
      setPhase({ kind: 'error', message: errorText(e) });
    }
  };

  const footer =
    phase.kind === 'done' || phase.kind === 'error' || blocked ? (
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
    ) : (
      <>
        <Button variant="secondary" onClick={onClose} disabled={writing}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => void run()} disabled={phase.kind !== 'ready'} loading={writing}>
          {mode === 'current' ? `Add tracing to ${now}` : `Create ${target} with tracing`}
        </Button>
      </>
    );

  return (
    <Modal title={`Add tracing: ${decisionName}`} onClose={writing ? () => {} : onClose} size="wide" footer={footer} closeOnBackdropClick={false} showCloseButton={!writing}>
      {phase.kind === 'loading' && <Loading message="Reading the decision and its rule sets..." />}
      {phase.kind === 'error' && <Alert variant="error">{phase.message}</Alert>}
      {phase.kind === 'writing' && (
        <p role="status" className="trace-gen__status">
          {phase.step}…
        </p>
      )}
      {phase.kind === 'done' && <GeneratedSummary result={phase.result} />}

      {prep && phase.kind === 'ready' && (
        <div className="trace-gen">
          {prep.blockers.map((b) => (
            <Alert key={b} variant="error">
              {b}
            </Alert>
          ))}

          <p className="trace-gen__intro">
            Tracing makes the decision return <code>decisionTrace</code>: one row for the decision, each rule set and rule
            that fired, each branch arm taken and each watched value, so SAS MAS Scorer can show the path a record took.
            {prep.analysis.traced && ' This decision already has tracing; running this again replaces it, keeping the reasons.'}
          </p>

          <fieldset className="trace-gen__section">
            <legend>Version</legend>
            {(
              [
                ['current', `Change the current version (${now})`],
                ['minor', `Create a new minor version (${decision!.majorRevision}.${decision!.minorRevision + 1})`],
                ['major', `Create a new major version (${decision!.majorRevision + 1}.0)`],
              ] as Array<[Mode, string]>
            ).map(([value, text]) => (
              <label key={value} className="trace-gen__choice">
                <input type="radio" name={`${uid}-mode`} value={value} checked={mode === value} onChange={() => setMode(value)} />
                {text}
              </label>
            ))}
            <p className="trace-pop__muted">
              Each traced rule set gets a new minor revision built from the revision this decision uses; SAS Intelligent
              Decisioning locks the revision it is made from. Nothing is published.
            </p>
          </fieldset>

          <fieldset className="trace-gen__section">
            <legend>Trace level</legend>
            {LEVELS.map((l) => (
              <label key={l.value} className="trace-gen__choice">
                <input type="radio" name={`${uid}-level`} value={l.value} checked={level === l.value} onChange={() => setLevel(l.value)} />
                <span>
                  <strong>{l.label}</strong>
                  {l.recommended && <> <Badge variant="info">Recommended</Badge></>}: {l.detail}
                </span>
              </label>
            ))}
            <p className="trace-pop__muted">
              Every call is traced at this level; callers send nothing for it. To change it, run Add tracing again.
            </p>
            {prep.analysis.traced && prep.analysis.level !== level && (
              <p className="trace-pop__muted">
                The decision is traced at the {LEVELS.find((l) => l.value === prep.analysis.level)?.label} level today.
              </p>
            )}
          </fieldset>

          <fieldset className="trace-gen__section">
            <legend>Rules ({prep.ruleSets.length} rule set{prep.ruleSets.length === 1 ? '' : 's'})</legend>
            {prep.ruleSets.length === 0 && (
              <p className="trace-pop__muted">
                {prep.skipped.length > 0 || prep.blockers.length > 0
                  ? 'No rule set can be traced; the reasons are listed below.'
                  : 'The decision has no rule sets to trace.'}
              </p>
            )}
            <p className="trace-pop__muted">
              A reason (up to {MAX_REASON_LENGTH} characters) and a variable whose value goes with it are optional; they
              are shown where the rule fired.
            </p>
            {prep.ruleSets.map((rs) => (
              <details key={rs.ruleSetId} className="trace-gen__ruleset" open={prep.ruleSets.length <= 3}>
                <summary>
                  {rs.name} <span className="trace-pop__muted">revision {rs.fromRevision}, {rs.rules.filter((r) => !r.traceOnly && !r.orRule).length} rules</span>
                </summary>
                {rs.latestRevision && (
                  <p className="trace-gen__note">
                    The decision uses revision {rs.fromRevision} while the latest is {rs.latestRevision}. The traced revision
                    is built from {rs.fromRevision}, without the changes made since.
                  </p>
                )}
                <table className="trace-gen__table">
                  <thead>
                    <tr>
                      <th scope="col">Rule</th>
                      <th scope="col">Reason</th>
                      <th scope="col">Value shown</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rs.rules.map((r) => {
                      if (r.traceOnly) {
                        return (
                          <tr key={r.name}>
                            <th scope="row">{r.name}</th>
                            <td colSpan={2} className="trace-pop__muted">
                              Only writes trace rows; left as it is.
                            </td>
                          </tr>
                        );
                      }
                      if (r.orRule) {
                        return (
                          <tr key={r.name}>
                            <th scope="row">{r.name}</th>
                            <td colSpan={2} className="trace-pop__muted">
                              OR rule: a match runs the actions of the rule above, so it is traced as that rule.
                            </td>
                          </tr>
                        );
                      }
                      return (
                        <RuleRow
                          key={r.name}
                          ruleSetId={rs.ruleSetId}
                          rule={r.name}
                          variables={rs.variables}
                          choice={ruleChoices.get(rs.ruleSetId)?.get(r.name.toLowerCase())}
                          onChange={setRule}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </details>
            ))}
          </fieldset>

          <fieldset className="trace-gen__section">
            <legend>Branch paths ({prep.analysis.arms.length})</legend>
            {prep.analysis.arms.length === 0 ? (
              <p className="trace-pop__muted">The decision has no branches.</p>
            ) : level < 2 ? (
              <p className="trace-pop__muted">
                At the Rules level, which way a row went at a branch is not written. Choose Branches or Values to follow
                the whole path.
              </p>
            ) : (
              <>
                <p className="trace-pop__muted">
                  Each path out of a branch gets a trace step at its start that writes &ldquo;this way was
                  taken&rdquo;, except one per branch: the last path without a reason needs none, because when none of
                  the others is written, that one was taken. A reason is optional and is shown where the row went that
                  way; giving one to every path of a branch gives them all a trace step.
                </p>
                <table className="trace-gen__table">
                  <thead>
                    <tr>
                      <th scope="col">Branch › path</th>
                      <th scope="col">Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prep.analysis.arms.map((a) => {
                      const key = armKey(a.branchStepId, a.ref);
                      return (
                        <tr key={key}>
                          <th scope="row">
                            {a.branchLabel} › {a.armLabel}
                            {unmarked.has(key) && <span className="trace-pop__muted"> (no trace step needed)</span>}
                          </th>
                          <td>
                            <input
                              className="sas-input"
                              aria-label={`Reason for ${a.branchLabel}, ${a.armLabel}`}
                              maxLength={MAX_REASON_LENGTH}
                              value={armReasons.get(key) ?? ''}
                              onChange={(e) => setArmReasons((prev) => new Map(prev).set(key, e.target.value))}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            )}
          </fieldset>

          <fieldset className="trace-gen__section">
            <legend>Watched variables ({watch.length} of at most {MAX_WATCHED})</legend>
            {watchable.length === 0 ? (
              <p className="trace-pop__muted">No variable of the decision is written by a step.</p>
            ) : level < 3 ? (
              <p className="trace-pop__muted">Choose the Values level to watch variables.</p>
            ) : (
              <>
                <p className="trace-pop__muted">
                  The trace gets the variable&rsquo;s value after each step that writes it. A traced rule set writes
                  the value itself, in a last rule; any other step that writes it gets two trace steps after it in the
                  decision. At most {MAX_WATCHED}, because each watched variable adds rows to every response.
                </p>
                <div className="trace-gen__watch">
                  {watchable.map((w) => {
                    const on = watch.includes(w.name);
                    return (
                      <label key={w.name} className="trace-gen__choice">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!on && watch.length >= MAX_WATCHED}
                          onChange={(e) => setWatch((prev) => (e.target.checked ? [...prev, w.name] : prev.filter((x) => x !== w.name)))}
                        />
                        {w.name}{' '}
                        <span className="trace-pop__muted">
                          ({w.writers} step{w.writers === 1 ? '' : 's'}
                          {(insideWriters.get(w.name) ?? 0) > 0
                            ? `, ${insideWriters.get(w.name) === w.writers ? (w.writers === 1 ? 'a traced rule set' : 'all traced rule sets') : `${insideWriters.get(w.name)} of them traced rule sets`}`
                            : ''}
                          )
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="trace-pop__muted" role="status">
                  {watch.length >= MAX_WATCHED ? `${MAX_WATCHED} are watched, the most there can be: untick one to choose another.` : ''}
                </p>
              </>
            )}
          </fieldset>

          <section className="trace-gen__section" aria-label="What will be written">
            <h3 className="trace-gen__heading">What will be written</h3>
            <ul className="trace-gen__list">
              <li>
                {mode === 'current' ? `The current version ${now} of ${decisionName} is changed.` : `A new ${mode} version ${target} of ${decisionName}, with tracing.`}
              </li>
              {prep.ruleSets.length > 0 && <li>A new revision of {prep.ruleSets.map((r) => r.name).join(', ')}.</li>}
              {inside.size > 0 && (
                <li>
                  {prep.ruleSets
                    .filter((r) => inside.has(r.ruleSetId))
                    .map((r) => `${r.name} (${inside.get(r.ruleSetId)!.map((v: { variable: string }) => v.variable).join(', ')})`)
                    .join('; ')}{' '}
                  {inside.size === 1 ? 'writes its' : 'write their'} watched values in a last rule, {VALUES_RULE_NAME}.
                </li>
              )}
              <li>
                {(() => {
                  const n = traceStepCount(prep.analysis, level, watch, armReasons, inside);
                  return `${n} trace step${n === 1 ? '' : 's'} in the decision, hidden on the diagram unless Show trace steps is ticked.`;
                })()}
              </li>
              <li>
                {prep.shared.found
                  ? `The trace steps use "${ADD_ROW_RULE_SET_NAME}" revision ${prep.shared.found.revision} in ${SHARED_FOLDER_PATH}.`
                  : `"${ADD_ROW_RULE_SET_NAME}" is created in ${SHARED_FOLDER_PATH}${prep.shared.folderMissing ? ' (and the folder)' : ''}, and its first revision locked. This needs write access there.`}
              </li>
              {prep.analysis.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
              {prep.skipped.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </section>

          {/* The gist of what will be written, kept in view while scrolling the choices. */}
          <p className="trace-gen__sticky" aria-hidden="true">
            {mode === 'current' ? `Changes version ${now}` : `New ${mode} version ${target}`} ·{' '}
            {LEVELS.find((l) => l.value === level)?.label} level ·{' '}
            {(() => {
              const n = traceStepCount(prep.analysis, level, watch, armReasons, inside);
              return `${n} trace step${n === 1 ? '' : 's'}`;
            })()}
            {prep.ruleSets.length > 0 && ` · ${prep.ruleSets.length} rule set${prep.ruleSets.length === 1 ? '' : 's'} get a new revision`}
          </p>
        </div>
      )}
    </Modal>
  );
};

const GeneratedSummary: React.FC<{ result: GenerateResult }> = ({ result }) => (
  <div className="trace-gen" role="status">
    <Alert variant="success">Tracing was added: the decision is now at version {result.decisionRevision}.</Alert>
    <ul className="trace-gen__list">
      {result.ruleSets.map((r) => (
        <li key={r.name}>
          {r.name}: revision {r.to}, built from {r.from}
          {r.foreign.length > 0 && ` (left as they were: ${r.foreign.join(', ')})`}.
        </li>
      ))}
      <li>
        {result.shared.created ? `"${ADD_ROW_RULE_SET_NAME}" was created` : `"${ADD_ROW_RULE_SET_NAME}" was used`}, revision{' '}
        {result.shared.revision}.
      </li>
    </ul>
    <p>
      Publish the decision to MAS or SCR as usual, then score it to see the path: every call is traced at the level
      chosen here.
    </p>
  </div>
);

export default TraceGeneratorDialog;
