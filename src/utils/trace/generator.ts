// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The trace generator's pure part: what a traced decision and its traced
 * rule sets look like, worked out from their JSON. Nothing here calls SAS
 * Viya; src/api/traceGenerator.ts reads the assets, asks this module for
 * the traced form and writes it back.
 *
 * The trace level is chosen when tracing is added and kept in the decision:
 * callers send nothing for it. What a traced decision gets (the shapes were
 * checked on MAS on 4 December 2026):
 * - at the start, one Variable Assignment node that sets the grid with the
 *   decision row already in it, and the level;
 * - in each traced rule set, a first rule that writes the rule set row
 *   (with the revision in ver), and in each rule a complex action that
 *   writes the rule row (every level);
 * - from level 2, at the start of every branch arm but one, an assignment
 *   node with the branch row's values followed by the shared "Add trace row"
 *   rule set, which appends the row. The arm left without a marker (the
 *   last one without a reason: the default, No, or the last A/B case) needs
 *   none: a marked arm writes its row first, so when no row of the branch
 *   comes next, the replay knows that arm was taken;
 * - at level 3, the value of each watched variable after each node that
 *   writes it. A traced rule set writes the rows itself, in a last rule
 *   (decisionTrace_values) that reads its own output terms, so its steps
 *   need no markers; any other node gets an assignment node and the shared
 *   rule set after it, with the variable mapped to its num or chr term.
 *
 * Only the markers the level needs are added. The shared rule set still
 * checks the level in its rule conditions, so decisions traced by earlier
 * builds, which take the level as an input, keep working.
 *
 * Running it again on a traced decision gives the same result: the old
 * markers are taken out and written anew, and trace actions in rules are
 * replaced, keeping their reasons and figures unless new ones are given.
 */

import type { DecisionFlow, SignatureVar, Step, StepMapping, VariableAssignment } from '../../types/sid';
import type { BusinessRule, RuleAction, RuleSetSignatureTerm } from '../../api/rulesets';
import { classifyStep, extractSteps } from '../classify';
import { isMarkerAssignment, isMarkerRuleSet } from './replay';
import { TRACE_LEVEL_INPUT, TRACE_OUTPUT } from './contract';

export const ADD_ROW_RULE_SET_NAME = 'Add trace row';
export const SHARED_FOLDER_PATH = '/Public/MAS Module Scorer';
export const ENTRY_RULE_NAME = 'decisionTrace_entry';
/** The last rule of a traced rule set at the Values level: one value row per watched output. */
export const VALUES_RULE_NAME = 'decisionTrace_values';
/** Reasons travel in every response, so they are kept short. */
export const MAX_REASON_LENGTH = 100;
/** Watching more multiplies the rows; three to five is a sensible ceiling. */
export const MAX_WATCHED = 5;

const STEP_ASSIGNMENT = 'application/vnd.sas.decision.step.variable.assignment';
const START_NAME = 'Trace: start';
const STEP_RULESET = 'application/vnd.sas.decision.step.ruleset';

const ROW = 'decisionTraceRow';
const KIND = 'decisionTraceKind';
const ID = 'decisionTraceId';
const REF = 'decisionTraceRef';
const VER = 'decisionTraceVer';
const REASON = 'decisionTraceReason';
const NUM = 'decisionTraceNum';
const CHR = 'decisionTraceChr';

const GRID_METADATA = [
  { kind: 'string' }, { id: 'string' }, { ref: 'string' }, { ver: 'string' },
  { num: 'decimal' }, { chr: 'string' }, { reason: 'string' },
];

/** The empty grid: the seven columns and no rows. */
export const EMPTY_GRID = JSON.stringify([{ metadata: GRID_METADATA }, { data: [] }]);

/** The grid a trace starts with: the seven columns and the decision row. */
export const startGrid = (decisionId: string, revisionId: string): string =>
  JSON.stringify([{ metadata: GRID_METADATA }, { data: [['decision', decisionId, '', revisionId, null, '', '']] }]);

export type TraceLevel = 1 | 2 | 3;

const lower = (s: string): string => s.toLowerCase();
const same = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && lower(a) === lower(b);

/** A text constant inside a DS2 expression. */
export const ds2String = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** A reason as it may be written: one line, at most MAX_REASON_LENGTH characters. */
export const cleanReason = (s: string | null | undefined): string =>
  (s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_REASON_LENGTH);

/* ------------------------------------------------------------------ */
/*  The shared "Add trace row" rule set                                */
/* ------------------------------------------------------------------ */

export const ADD_ROW_SIGNATURE: RuleSetSignatureTerm[] = [
  { name: TRACE_OUTPUT, dataType: 'dataGrid', direction: 'inOut' },
  { name: TRACE_LEVEL_INPUT, dataType: 'integer', direction: 'input' },
  { name: KIND, dataType: 'string', direction: 'input' },
  { name: ID, dataType: 'string', direction: 'input' },
  { name: REF, dataType: 'string', direction: 'input' },
  { name: VER, dataType: 'string', direction: 'input' },
  { name: REASON, dataType: 'string', direction: 'input' },
  { name: NUM, dataType: 'decimal', direction: 'input' },
  { name: CHR, dataType: 'string', direction: 'input' },
  { name: ROW, dataType: 'integer', direction: 'output' },
];

const ADD_ROW_ACTION = [
  `${ROW} = DATAGRID_ADDROW(${TRACE_OUTPUT});`,
  ...[['kind', KIND], ['id', ID], ['ref', REF], ['ver', VER], ['num', NUM], ['chr', CHR], ['reason', REASON]].map(
    ([col, v]) => `DATAGRID_SET(${TRACE_OUTPUT}, '${col}', ${ROW}, ${v});`,
  ),
].join(' ');

/** The rules of the shared rule set: one per row kind, each only at the level that asks for it. */
export function addRowRules(): BusinessRule[] {
  const rule = (name: string, conditional: string, condition: string): BusinessRule => ({
    id: '',
    name,
    conditional,
    ruleFiredTrackingEnabled: false,
    conditions: [{ type: 'complex', expression: condition }],
    actions: [{ type: 'complex', expression: ADD_ROW_ACTION }],
  });
  return [
    rule('add_decision_row', 'if', `${KIND} = 'decision' and ${TRACE_LEVEL_INPUT} >= 1`),
    rule('add_branch_row', 'elseif', `(${KIND} = 'branch' or ${KIND} = 'point') and ${TRACE_LEVEL_INPUT} >= 2`),
    rule('add_value_row', 'elseif', `${KIND} = 'value' and ${TRACE_LEVEL_INPUT} >= 3`),
  ];
}

/** Terms of the shared rule set's signature that are missing or of another type. */
export function addRowSignatureProblems(signature: readonly RuleSetSignatureTerm[] | undefined): string[] {
  const problems: string[] = [];
  for (const want of ADD_ROW_SIGNATURE) {
    const have = signature?.find((t) => same(t.name, want.name));
    if (!have) problems.push(`${want.name} is missing`);
    else if (lower(have.dataType) !== lower(want.dataType)) problems.push(`${want.name} is ${have.dataType}, not ${want.dataType}`);
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/*  Rules                                                              */
/* ------------------------------------------------------------------ */

const WRITES_GRID = /\bDATAGRID_(?:ADDROW|CREATE|SET)\s*\(\s*decisionTrace\b/i;

/**
 * An action that writes the trace: a complex action that adds to or sets
 * the grid (the generator writes one per rule; a CSV import one per
 * DATAGRID call), or an assignment to the grid or its row number (a CSV
 * import types them that way).
 */
export const isTraceAction = (a: RuleAction | undefined): boolean => {
  if (!a) return false;
  const type = lower(a.type ?? '');
  if (type === 'complex') return WRITES_GRID.test(a.expression ?? '');
  if (type === 'assignment') return same(a.term?.name, TRACE_OUTPUT) || same(a.term?.name, ROW);
  return false;
};

/** A rule that does nothing but write trace rows (an entry rule, or a hand-written trace rule). */
export const isTraceOnlyRule = (rule: Pick<BusinessRule, 'actions'>): boolean =>
  (rule.actions?.length ?? 0) > 0 && rule.actions!.every((a) => isTraceAction(a));

/** The rule that writes the rule set row. */
/**
 * An OR rule: its conditions widen those of the rule above, and a match runs
 * that rule's actions, so it can have no actions of its own (SAS Business
 * Rules refuses them). Its matches are traced, and counted, as that rule.
 */
export const isOrRule = (rule: Pick<BusinessRule, 'conditional'>): boolean => lower(rule.conditional ?? '') === 'or';

export const isEntryRule = (rule: Pick<BusinessRule, 'actions' | 'name'>): boolean =>
  isTraceOnlyRule(rule) &&
  (same(rule.name, ENTRY_RULE_NAME) ||
    rule.actions!.some((a) => /DATAGRID_SET\s*\(\s*decisionTrace\s*,\s*'kind'\s*,\s*\w+\s*,\s*'ruleset'\s*\)/i.test(a.expression ?? '')));

const cellOf = (expression: string, col: 'reason' | 'num' | 'chr'): string | null => {
  const m = new RegExp(`DATAGRID_SET\\s*\\(\\s*decisionTrace\\s*,\\s*'${col}'\\s*,\\s*\\w+\\s*,\\s*('(?:[^']|'')*'|[A-Za-z_][\\w.]*)\\s*\\)`, 'i').exec(
    expression,
  );
  return m ? m[1] : null;
};

/** What a rule's trace action says today: its reason and the variable its figure comes from. */
export function ruleTraceOf(rule: BusinessRule): { reason: string | null; figure: string | null } {
  // An imported rule writes its cells in several actions: read them all.
  const expression = (rule.actions ?? []).filter((a) => isTraceAction(a)).map((a) => a.expression ?? '').join(' ');
  if (!expression) return { reason: null, figure: null };
  const reason = cellOf(expression, 'reason');
  const figure = cellOf(expression, 'num') ?? cellOf(expression, 'chr');
  return {
    reason: reason?.startsWith("'") ? reason.slice(1, -1).replace(/''/g, "'") : null,
    figure: figure && !figure.startsWith("'") ? figure : null,
  };
}

export interface RuleTraceChoice {
  /** The reason written with the rule row; empty for none. */
  reason: string;
  /** A variable whose value goes with the reason (its number, or its text when `figureIsText`). */
  figure: string | null;
  figureIsText?: boolean;
}

/** The complex action a traced rule gets, written only from level 1. */
export function ruleTraceAction(ruleName: string, choice: RuleTraceChoice | undefined): string {
  const parts = [
    `${ROW} = DATAGRID_ADDROW(${TRACE_OUTPUT});`,
    `DATAGRID_SET(${TRACE_OUTPUT}, 'kind', ${ROW}, 'rule');`,
    `DATAGRID_SET(${TRACE_OUTPUT}, 'id', ${ROW}, ${ds2String(ruleName)});`,
  ];
  if (choice?.figure) parts.push(`DATAGRID_SET(${TRACE_OUTPUT}, '${choice.figureIsText ? 'chr' : 'num'}', ${ROW}, ${choice.figure});`);
  const reason = cleanReason(choice?.reason);
  if (reason) parts.push(`DATAGRID_SET(${TRACE_OUTPUT}, 'reason', ${ROW}, ${ds2String(reason)});`);
  return `if ${TRACE_LEVEL_INPUT} >= 1 then do; ${parts.join(' ')} end;`;
}

/** The entry rule's action: the rule set row with the rule set ID and the revision that runs. */
export function entryAction(ruleSetId: string, revisionId: string): string {
  return [
    `${ROW} = DATAGRID_ADDROW(${TRACE_OUTPUT});`,
    `DATAGRID_SET(${TRACE_OUTPUT}, 'kind', ${ROW}, 'ruleset');`,
    `DATAGRID_SET(${TRACE_OUTPUT}, 'id', ${ROW}, ${ds2String(ruleSetId)});`,
    `DATAGRID_SET(${TRACE_OUTPUT}, 'ver', ${ROW}, ${ds2String(revisionId)});`,
  ].join(' ');
}

export function entryRule(ruleSetId: string, revisionId: string, existing?: BusinessRule): BusinessRule {
  // An imported entry rule has assignments first; its complex action is the one to keep.
  const base = existing?.actions?.find((a) => lower(a.type ?? '') === 'complex') ?? {};
  return {
    ...(existing ?? { id: '' }),
    name: existing?.name ?? ENTRY_RULE_NAME,
    conditional: 'if',
    ruleFiredTrackingEnabled: false,
    conditions: [{ type: 'complex', expression: `${TRACE_LEVEL_INPUT} >= 1` }],
    actions: [{ ...base, type: 'complex', expression: entryAction(ruleSetId, revisionId) }],
  };
}

/** A watched variable a traced rule set writes itself: its own term, and the decision variable it is mapped to. */
export interface RuleSetValue {
  term: string;
  variable: string;
  isText: boolean;
}

const WRITES_VALUE_KIND = /DATAGRID_SET\s*\(\s*decisionTrace\s*,\s*'kind'\s*,\s*\w+\s*,\s*'value'\s*\)/i;

/** The rule that writes the watched values at the end of a traced rule set. */
export const isValuesRule = (rule: Pick<BusinessRule, 'actions' | 'name'>): boolean =>
  isTraceOnlyRule(rule) && (same(rule.name, VALUES_RULE_NAME) || rule.actions!.some((a) => WRITES_VALUE_KIND.test(a.expression ?? '')));

/**
 * The values rule: from level 3, one value row per watched variable, with
 * the value the rule set's term has after its other rules ran. It is an
 * `if` rule of its own, so it runs whichever rule above fired.
 */
export function valuesRule(values: readonly RuleSetValue[], existing?: BusinessRule): BusinessRule {
  const parts = values.flatMap((v) => [
    `${ROW} = DATAGRID_ADDROW(${TRACE_OUTPUT});`,
    `DATAGRID_SET(${TRACE_OUTPUT}, 'kind', ${ROW}, 'value');`,
    `DATAGRID_SET(${TRACE_OUTPUT}, 'id', ${ROW}, ${ds2String(v.variable)});`,
    `DATAGRID_SET(${TRACE_OUTPUT}, '${v.isText ? 'chr' : 'num'}', ${ROW}, ${v.term});`,
  ]);
  const base = existing?.actions?.find((a) => lower(a.type ?? '') === 'complex') ?? {};
  return {
    ...(existing ?? { id: '' }),
    name: VALUES_RULE_NAME,
    conditional: 'if',
    ruleFiredTrackingEnabled: false,
    conditions: [{ type: 'complex', expression: `${TRACE_LEVEL_INPUT} >= 3` }],
    actions: [{ ...base, type: 'complex', expression: parts.join(' ') }],
  };
}

/** The decision variables a values rule writes. */
export function valuesRuleVariables(rule: Pick<BusinessRule, 'actions'>): string[] {
  const out: string[] = [];
  for (const a of rule.actions ?? []) {
    const re = /DATAGRID_SET\s*\(\s*decisionTrace\s*,\s*'id'\s*,\s*\w+\s*,\s*'((?:[^']|'')*)'\s*\)/gi;
    for (let m = re.exec(a.expression ?? ''); m; m = re.exec(a.expression ?? '')) out.push(m[1].replace(/''/g, "'"));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Rules Import                                                       */
/* ------------------------------------------------------------------ */

/**
 * The entry rule as Rules Import adds it to a CSV, one row per element.
 * The rule import takes one statement per action and refuses `if` in one,
 * so these rows type the trace terms (the level as integer through the
 * condition, the row number as integer, and the grid as datagrid, without
 * which SID generates no code) and write the rule set row from level 1.
 * The rule set's ID is not known before the import; importedEntryRule adds it.
 */
export const IMPORT_ENTRY_ROWS: ReadonlyArray<{
  datatype: string;
  term: string;
  expression: string;
  type: 'CONDITION' | 'ACTION';
  order: number;
}> = [
  { datatype: 'integer', term: TRACE_LEVEL_INPUT, expression: '>= 1', type: 'CONDITION', order: 1 },
  { datatype: 'integer', term: ROW, expression: `DATAGRID_ADDROW(${TRACE_OUTPUT})`, type: 'ACTION', order: 1 },
  { datatype: 'dataGrid', term: TRACE_OUTPUT, expression: TRACE_OUTPUT, type: 'ACTION', order: 2 },
  { datatype: '', term: '', expression: `DATAGRID_SET(${TRACE_OUTPUT}, 'kind', ${ROW}, 'ruleset')`, type: 'ACTION', order: 3 },
];

export const IMPORT_ENTRY_DESCRIPTION = 'Writes the rule set row of the decision trace';

const SETS_ID = /DATAGRID_SET\s*\(\s*decisionTrace\s*,\s*'id'/i;

/**
 * An imported entry rule with the rule set's ID in its row: its actions as
 * imported, and a complex action that writes the ID (replacing an older
 * one). No version is written, so a played run reads the rules of the
 * version the decision uses; Add tracing on the decision stamps it.
 */
export function importedEntryRule(rule: BusinessRule, ruleSetId: string): BusinessRule {
  const kept = (rule.actions ?? []).filter((a) => !(lower(a.type ?? '') === 'complex' && SETS_ID.test(a.expression ?? '')));
  return {
    ...rule,
    actions: [...kept, { type: 'complex', expression: `DATAGRID_SET(${TRACE_OUTPUT}, 'id', ${ROW}, ${ds2String(ruleSetId)})` }],
  };
}

/**
 * A rule with the generator's trace action (written from level 1), keeping
 * the reason and value an older trace action had; null when it has that
 * action already, or only writes trace rows.
 */
export function withRuleTrace(rule: BusinessRule): BusinessRule | null {
  if (isTraceOnlyRule(rule) || isOrRule(rule)) return null;
  const before = ruleTraceOf(rule);
  const action = ruleTraceAction(rule.name, { reason: before.reason ?? '', figure: before.figure });
  const trace = (rule.actions ?? []).filter((a) => isTraceAction(a));
  if (trace.length === 1 && trace[0].expression === action) return null;
  const kept = (rule.actions ?? []).filter((a) => !isTraceAction(a));
  const old = trace.find((a) => lower(a.type ?? '') === 'complex') ?? {};
  return { ...rule, actions: [...kept, { ...old, type: 'complex', expression: action }] };
}

export interface TracedRules {
  /** The rules in their new order: the entry rule first. */
  rules: BusinessRule[];
  /** Rule IDs whose content changed (the entry rule included when it existed). */
  changed: string[];
  /** Trace-only rules the generator did not write; left as they are. */
  foreign: string[];
}

/**
 * The traced form of a rule set's rules: an entry rule first, in every
 * other rule its trace action (replacing an older one), and last, when the
 * rule set writes watched variables, the values rule (replacing an older
 * one; none when `values` is empty). Rules that only write trace rows and
 * are neither are left alone and listed; OR rules are left alone (see
 * isOrRule).
 */
export function traceRules(
  rules: readonly BusinessRule[],
  ruleSetId: string,
  revisionId: string,
  choices: ReadonlyMap<string, RuleTraceChoice>,
  values: readonly RuleSetValue[] = [],
): TracedRules {
  const existingEntry = rules.find((r) => isEntryRule(r));
  const existingValues = rules.find((r) => r !== existingEntry && isValuesRule(r));
  const out: BusinessRule[] = [entryRule(ruleSetId, revisionId, existingEntry)];
  const changed: string[] = existingEntry?.id ? [existingEntry.id] : [];
  const foreign: string[] = [];
  for (const rule of rules) {
    if (rule === existingEntry || rule === existingValues) continue;
    if (isTraceOnlyRule(rule)) {
      foreign.push(rule.name);
      out.push(rule);
      continue;
    }
    // The rule above writes the row for an OR rule's matches.
    if (isOrRule(rule)) {
      out.push(rule);
      continue;
    }
    const before = ruleTraceOf(rule);
    const choice = choices.get(lower(rule.name)) ?? { reason: before.reason ?? '', figure: before.figure };
    const kept = (rule.actions ?? []).filter((a) => !isTraceAction(a));
    const action = ruleTraceAction(rule.name, choice);
    const old = (rule.actions ?? []).find((a) => isTraceAction(a) && lower(a.type ?? '') === 'complex');
    const next: BusinessRule = { ...rule, actions: [...kept, { ...(old ?? {}), type: 'complex', expression: action }] };
    if (old?.expression !== action || kept.length + 1 !== (rule.actions ?? []).length) changed.push(rule.id);
    out.push(next);
  }
  if (values.length > 0) {
    const next = valuesRule(values, existingValues);
    out.push(next);
    if (existingValues && existingValues.actions?.[0]?.expression !== next.actions?.[0]?.expression) changed.push(existingValues.id);
  } else if (existingValues) {
    changed.push(existingValues.id);
  }
  return { rules: out, changed: changed.filter(Boolean), foreign };
}

/** Terms a traced rule set needs in its signature, if it lacks them. */
export function ruleSetTermsToAdd(signature: readonly RuleSetSignatureTerm[] | undefined): RuleSetSignatureTerm[] {
  const want: RuleSetSignatureTerm[] = [
    { name: TRACE_OUTPUT, dataType: 'dataGrid', direction: 'inOut' },
    { name: TRACE_LEVEL_INPUT, dataType: 'integer', direction: 'input' },
    { name: ROW, dataType: 'integer', direction: 'output' },
  ];
  return want.filter((w) => !signature?.some((t) => same(t.name, w.name)));
}

/* ------------------------------------------------------------------ */
/*  The decision                                                       */
/* ------------------------------------------------------------------ */

export interface ArmInfo {
  /** The branching step's ID: the branch row's id. */
  branchStepId: string;
  /** Yes / No, a case ID, "default", or an A/B case ID: the branch row's ref. */
  ref: string;
  branchLabel: string;
  armLabel: string;
  /** The reason the arm's current marker writes, if any. */
  reason: string | null;
}

export interface TracedRuleSetStep {
  stepId: string;
  ruleSetId: string;
  name: string;
  /** The revision the decision pins, or null when it uses the current one. */
  versionId: string | null;
}

export interface FlowAnalysis {
  arms: ArmInfo[];
  /** Rule set steps the generator traces, one entry per step (not marker steps). */
  ruleSetSteps: TracedRuleSetStep[];
  /**
   * Variables that can be watched: scalar, not trace variables, with the
   * number of steps that write them and, for each of those that is a rule
   * set step, the rule set's ID.
   */
  watchable: Array<{ name: string; dataType: string; writers: number; ruleSetWriters: string[] }>;
  /** True when the decision already has a trace start. */
  traced: boolean;
  /** Variables the decision's value markers already watch. */
  watched: string[];
  /** The level the decision is traced at today; null when it is not traced. */
  level: TraceLevel | null;
  /** Steps the generator leaves alone, in words (sub-decisions, parallel processes). */
  notes: string[];
}

const SCALAR_NUMBER = new Set(['decimal', 'integer', 'date', 'datetime', 'boolean']);
const isTraceName = (n: string): boolean => /^decisionTrace/i.test(n) || same(n, TRACE_OUTPUT);

type Visit = (step: Step, parents: { arm: ArmInfo | null }) => void;

function walk(steps: Step[] | undefined, visit: Visit, arm: ArmInfo | null = null): void {
  for (const step of steps ?? []) {
    visit(step, { arm });
    if (step.branchCases?.length) {
      const label = step.name ?? 'Branch';
      for (const c of step.branchCases) walk(extractSteps(c.onTrue), visit, { branchStepId: step.id, ref: c.id, branchLabel: label, armLabel: c.label ?? c.id, reason: null });
      walk(extractSteps(step.defaultCase), visit, { branchStepId: step.id, ref: 'default', branchLabel: label, armLabel: 'Default', reason: null });
    } else if (step.abTestCases?.length) {
      for (const c of step.abTestCases) walk(extractSteps(c.onTrue), visit, { branchStepId: step.id, ref: c.id, branchLabel: step.name ?? 'A/B test', armLabel: c.label ?? c.id, reason: null });
    } else if (step.condition || step.conditionExpression) {
      const label = classifyStep(step).label;
      walk(extractSteps(step.onTrue), visit, { branchStepId: step.id, ref: 'Yes', branchLabel: label, armLabel: 'Yes', reason: null });
      walk(extractSteps(step.onFalse), visit, { branchStepId: step.id, ref: 'No', branchLabel: label, armLabel: 'No', reason: null });
    } else if (step.steps?.length) {
      walk(step.steps, visit, arm);
    }
  }
}

const assignedValue = (step: Step, name: string): string | null =>
  step.assignments?.find((a) => same(a.variableName, name))?.value ?? null;

/** The arms of a step, with the arm label, in the order SAS Intelligent Decisioning keeps them. */
function armsOf(step: Step): ArmInfo[] {
  if (step.branchCases?.length) {
    const label = step.name ?? 'Branch';
    return [
      ...step.branchCases.map((c) => ({ branchStepId: step.id, ref: c.id, branchLabel: label, armLabel: c.label ?? c.id, reason: null })),
      { branchStepId: step.id, ref: 'default', branchLabel: label, armLabel: 'Default', reason: null },
    ];
  }
  if (step.abTestCases?.length) {
    return step.abTestCases.map((c) => ({ branchStepId: step.id, ref: c.id, branchLabel: step.name ?? 'A/B test', armLabel: c.label ?? c.id, reason: null }));
  }
  if (step.condition || step.conditionExpression) {
    const label = classifyStep(step).label;
    return ['Yes', 'No'].map((ref) => ({ branchStepId: step.id, ref, branchLabel: label, armLabel: ref, reason: null }));
  }
  return [];
}

/** Whether a step writes a variable: it maps it out, or assigns it. */
function writes(step: Step, name: string): boolean {
  if (step.assignments?.some((a) => same(a.variableName, name))) return true;
  return !!step.mappings?.some((m) => same(m.targetDecisionTermName, name) && /out/i.test(m.direction));
}

const isMarker = (step: Step): boolean => isMarkerAssignment(step) || isMarkerRuleSet(step);

/** What the generator would trace in a decision, and what it already has. */
export function analyseFlow(decision: DecisionFlow): FlowAnalysis {
  const arms: ArmInfo[] = [];
  const ruleSetSteps: TracedRuleSetStep[] = [];
  const notes: string[] = [];
  let traced = false;
  let fixedLevel: number | null = null;
  let branchMarkers = 0;
  const watched = new Set<string>();
  let subDecisions = 0;
  let parallels = 0;
  const existingReasons = new Map<string, string>();
  const allSteps: Step[] = [];

  walk(decision.flow?.steps, (step) => {
    allSteps.push(step);
    if (isMarkerAssignment(step)) {
      if (same(assignedValue(step, KIND), 'decision') || same(step.name, START_NAME)) {
        traced = true;
        const level = Number(assignedValue(step, TRACE_LEVEL_INPUT));
        if (level >= 1 && level <= 3) fixedLevel = level;
      }
      if (same(assignedValue(step, KIND), 'value') && assignedValue(step, ID)) watched.add(assignedValue(step, ID)!);
      if (same(assignedValue(step, KIND), 'branch')) {
        branchMarkers++;
        const reason = cleanReason(assignedValue(step, REASON));
        if (reason) existingReasons.set(lower(`${assignedValue(step, ID)}|${assignedValue(step, REF)}`), reason);
      }
      return;
    }
    if (isMarkerRuleSet(step)) return;
    arms.push(...armsOf(step));
    if (step.ruleset) {
      ruleSetSteps.push({ stepId: step.id, ruleSetId: step.ruleset.id, name: step.ruleset.name, versionId: step.ruleset.versionId ?? null });
    }
    const type = classifyStep(step).nodeType;
    if (type === 'decision') subDecisions++;
    if (type === 'parallel') parallels++;
  });

  for (const a of arms) a.reason = existingReasons.get(lower(`${a.branchStepId}|${a.ref}`)) ?? null;
  if (subDecisions > 0) {
    notes.push(
      `${subDecisions} sub-decision${subDecisions === 1 ? ' is' : 's are'} not traced inside: ${subDecisions === 1 ? 'it shows' : 'they show'} as one step on the path, and a path stops at a branch inside ${subDecisions === 1 ? 'it' : 'them'}.`,
    );
  }
  if (parallels > 0) notes.push('A parallel process is not traced inside: a path stops where it starts.');

  const watchable = (decision.signature ?? [])
    .filter((v) => !isTraceName(v.name) && (SCALAR_NUMBER.has(lower(v.dataType)) || lower(v.dataType) === 'string'))
    .map((v) => {
      const writers = allSteps.filter((s) => !isMarker(s) && writes(s, v.name));
      return { name: v.name, dataType: v.dataType, writers: writers.length, ruleSetWriters: writers.flatMap((s) => (s.ruleset ? [s.ruleset.id] : [])) };
    });

  // A decision traced with the level as an input has every marker: its level is what its markers can show.
  const level: TraceLevel | null = !traced
    ? null
    : ((fixedLevel ?? (watched.size > 0 ? 3 : branchMarkers > 0 ? 2 : 1)) as TraceLevel);
  return { arms, ruleSetSteps, watchable, traced, watched: [...watched], level, notes };
}

/**
 * Which arm of a branch is left without a marker: the last one without a
 * reason, or none when every arm has one. Arms are in the order armsOf gives.
 */
export function unmarkedArmIndex(arms: readonly ArmInfo[], reasonOf: (arm: ArmInfo) => string): number {
  for (let i = arms.length - 1; i >= 0; i--) if (!cleanReason(reasonOf(arms[i]))) return i;
  return -1;
}

/**
 * Which watched variables each rule set could write itself: for every rule
 * set whose steps all map the same watched variables out of the same terms,
 * those terms. A rule set whose steps differ gets no entry (its steps keep
 * value markers), and so does a boolean variable.
 */
export function ruleSetValuePlans(decision: DecisionFlow, watch: readonly string[]): Map<string, RuleSetValue[]> {
  const typeOf = new Map((decision.signature ?? []).map((v) => [lower(v.name), v]));
  const plans = new Map<string, RuleSetValue[]>();
  const mixed = new Set<string>();
  walk(decision.flow?.steps, (step) => {
    if (!step.ruleset || isMarker(step)) return;
    const values: RuleSetValue[] = [];
    for (const w of watch) {
      const v = typeOf.get(lower(w));
      if (!v || lower(v.dataType) === 'boolean') continue;
      const m = step.mappings?.find((x) => same(x.targetDecisionTermName, w) && /out/i.test(x.direction));
      if (m) values.push({ term: m.stepTermName, variable: v.name, isText: lower(v.dataType) === 'string' });
    }
    const id = step.ruleset.id;
    const before = plans.get(id);
    if (before && JSON.stringify(before) !== JSON.stringify(values)) mixed.add(id);
    plans.set(id, values);
  });
  for (const [id, values] of plans) if (mixed.has(id) || values.length === 0) plans.delete(id);
  return plans;
}

/**
 * The plans the traced rule sets can carry: only rule sets being traced,
 * and only values whose term the rule set has as an output (`outputTerms`;
 * empty for a rule set that cannot write them, such as a filtering one).
 */
export function eligibleValuePlans(
  plans: ReadonlyMap<string, readonly RuleSetValue[]>,
  ruleSets: ReadonlyArray<{ ruleSetId: string; outputTerms: readonly string[] }>,
): Map<string, RuleSetValue[]> {
  const out = new Map<string, RuleSetValue[]>();
  for (const rs of ruleSets) {
    const values = (plans.get(rs.ruleSetId) ?? []).filter((v) => rs.outputTerms.some((t) => same(t, v.term)));
    if (values.length > 0) out.set(rs.ruleSetId, values);
  }
  return out;
}

const writtenInside = (inside: ReadonlyMap<string, readonly RuleSetValue[]> | undefined, ruleSetId: string | undefined, variable: string): boolean =>
  !!ruleSetId && !!inside?.get(ruleSetId)?.some((v) => same(v.variable, variable));

/** Arm reasons as traceFlow writes them: the one given, else the current one. */
const reasonFor = (arm: ArmInfo, given: ReadonlyMap<string, string>): string =>
  given.get(armKey(arm.branchStepId, arm.ref)) ?? arm.reason ?? '';

/**
 * The steps traceFlow adds to a decision: the start, from level 2 two per
 * branch arm but one per branch whose arms do not all have a reason, and at
 * level 3 two per watched variable for each step that writes it, except
 * rule set steps that write it themselves (`inside`, see eligibleValuePlans).
 */
export function traceStepCount(
  analysis: Pick<FlowAnalysis, 'arms' | 'watchable'>,
  level: TraceLevel,
  watch: readonly string[],
  armReasons: ReadonlyMap<string, string> = new Map(),
  inside: ReadonlyMap<string, readonly RuleSetValue[]> = new Map(),
): number {
  const branches = new Map<string, ArmInfo[]>();
  for (const a of analysis.arms) (branches.get(a.branchStepId) ?? branches.set(a.branchStepId, []).get(a.branchStepId)!).push(a);
  const bare = [...branches.values()].filter((arms) => unmarkedArmIndex(arms, (a) => reasonFor(a, armReasons)) >= 0).length;
  const arms = level >= 2 ? (analysis.arms.length - bare) * 2 : 0;
  const values =
    level >= 3
      ? watch.reduce((n, w) => {
          const v = analysis.watchable.find((x) => same(x.name, w));
          if (!v) return n;
          return n + 2 * (v.writers - v.ruleSetWriters.filter((id) => writtenInside(inside, id, v.name)).length);
        }, 0)
      : 0;
  return 1 + arms + values;
}

export interface FlowTraceOptions {
  /** The level every call is traced at: 1 rules, 2 adds branches, 3 adds watched values. */
  level: TraceLevel;
  /** Arm reasons keyed by `branchStepId|ref` (lower case); a missing key keeps the current reason. */
  armReasons: ReadonlyMap<string, string>;
  /** Variables to write a value row for after each step that writes them (level 3). */
  watch: readonly string[];
}

export interface FlowTraceContext {
  /** The decision revision being written, for the decision row's ver. */
  revisionId: string;
  /** The shared rule set and the revision every marker uses. */
  addRow: { id: string; name: string; versionId: string };
  /**
   * Rule set ID → the revision its steps use (null: the current one) and the
   * traced revision they should use. Only steps on `from` are moved.
   */
  ruleSetVersions: ReadonlyMap<string, { from: string | null; to: string }>;
  /**
   * Rule set ID → the watched variables its traced revision writes itself
   * (see eligibleValuePlans). Steps moved to that revision get no value
   * markers for them.
   */
  ruleSetValues?: ReadonlyMap<string, readonly RuleSetValue[]>;
}

export const armKey = (branchStepId: string, ref: string): string => lower(`${branchStepId}|${ref}`);

const mapping = (direction: string, stepTermName: string, targetDecisionTermName: string): StepMapping => ({
  direction,
  stepTermName,
  targetDecisionTermName,
});

function assignmentStep(name: string, values: Array<[string, string, string]>): Step {
  return {
    id: '',
    type: STEP_ASSIGNMENT,
    name,
    assignments: values.map(([variableName, dataType, value]) => ({ id: '', variableName, dataType, value }) as VariableAssignment),
  };
}

const markerValues = (kind: string, id: string, ref = '', ver = '', reason = ''): Array<[string, string, string]> => [
  [KIND, 'string', kind],
  [ID, 'string', id],
  [REF, 'string', ref],
  [VER, 'string', ver],
  [REASON, 'string', cleanReason(reason)],
];

function addRowStep(ctx: FlowTraceContext, value?: { name: string; isText: boolean }): Step {
  return {
    id: '',
    type: STEP_RULESET,
    ruleset: { id: ctx.addRow.id, name: ctx.addRow.name, versionId: ctx.addRow.versionId },
    mappings: [
      mapping('inOut', TRACE_OUTPUT, TRACE_OUTPUT),
      mapping('input', TRACE_LEVEL_INPUT, TRACE_LEVEL_INPUT),
      mapping('input', KIND, KIND),
      mapping('input', ID, ID),
      mapping('input', REF, REF),
      mapping('input', VER, VER),
      mapping('input', REASON, REASON),
      mapping('input', NUM, value && !value.isText ? value.name : NUM),
      mapping('input', CHR, value?.isText ? value.name : CHR),
      mapping('output', ROW, ROW),
    ],
  };
}

/** Copy a step list without trace markers, at every depth. */
function stripMarkers(steps: Step[]): Step[] {
  const out: Step[] = [];
  for (const step of steps) {
    if (isMarker(step)) continue;
    const s: Step = { ...step };
    const block = (b: Step['onTrue']): Step['onTrue'] => {
      if (!b) return b;
      if (Array.isArray(b)) return stripMarkers(b);
      if ('steps' in b && Array.isArray(b.steps)) return { ...b, steps: stripMarkers(b.steps) };
      return isMarker(b as Step) ? { steps: [] } : b;
    };
    if (s.branchCases) s.branchCases = s.branchCases.map((c) => ({ ...c, onTrue: block(c.onTrue) }));
    if (s.defaultCase) s.defaultCase = block(s.defaultCase) as Step['defaultCase'];
    if (s.abTestCases) s.abTestCases = s.abTestCases.map((c) => ({ ...c, onTrue: block(c.onTrue) }));
    if (s.onTrue) s.onTrue = block(s.onTrue);
    if (s.onFalse) s.onFalse = block(s.onFalse);
    if (s.steps) s.steps = stripMarkers(s.steps);
    out.push(s);
  }
  return out;
}

/** Put steps at the front of an arm, whatever shape the arm has (none, a block, a list, one step). */
function prepend(arm: Step['onTrue'] | undefined, add: Step[]): Step['onTrue'] {
  if (add.length === 0) return arm;
  if (!arm) return { steps: add };
  if (Array.isArray(arm)) return { steps: [...add, ...arm] };
  if ('steps' in arm && Array.isArray(arm.steps)) return { ...arm, steps: [...add, ...arm.steps] };
  return { steps: [...add, arm as Step] };
}

/**
 * The decision with its trace: signature terms, start, rule set mappings,
 * arm markers and value markers. The input is not changed.
 */
export function traceFlow(decision: DecisionFlow, options: FlowTraceOptions, ctx: FlowTraceContext): DecisionFlow {
  const signature = traceSignature(decision.signature ?? []);
  const typeOf = new Map(signature.map((v) => [lower(v.name), lower(v.dataType)]));
  const markArms = options.level >= 2;
  const watch = options.level >= 3 ? options.watch.filter((w) => typeOf.has(lower(w))) : [];
  const existingReasons = new Map(analyseFlow(decision).arms.map((a) => [armKey(a.branchStepId, a.ref), a.reason ?? '']));

  const reasonOf = (arm: ArmInfo): string => {
    const key = armKey(arm.branchStepId, arm.ref);
    return options.armReasons.get(key) ?? existingReasons.get(key) ?? '';
  };
  const marker = (arm: ArmInfo, arms: readonly ArmInfo[]): Step[] => {
    if (!markArms || arms[unmarkedArmIndex(arms, reasonOf)] === arm) return [];
    const reason = reasonOf(arm);
    return [assignmentStep(`Trace: ${arm.branchLabel} › ${arm.armLabel}`, markerValues('branch', arm.branchStepId, arm.ref, '', reason)), addRowStep(ctx)];
  };

  const instrument = (steps: Step[]): Step[] => {
    const out: Step[] = [];
    for (const original of steps) {
      const step: Step = { ...original };
      const move = step.ruleset ? ctx.ruleSetVersions.get(step.ruleset.id) : undefined;
      const moved = !!step.ruleset && !!move && (step.ruleset.versionId ?? null) === move.from;
      const inside = moved ? step.ruleset!.id : undefined;
      if (step.ruleset && moved) {
        step.ruleset = { ...step.ruleset, versionId: move.to };
        const maps = [...(step.mappings ?? [])];
        const need: StepMapping[] = [
          mapping('inOut', TRACE_OUTPUT, TRACE_OUTPUT),
          mapping('input', TRACE_LEVEL_INPUT, TRACE_LEVEL_INPUT),
          mapping('output', ROW, ROW),
        ];
        for (const m of need) if (!maps.some((x) => same(x.stepTermName, m.stepTermName))) maps.push(m);
        step.mappings = maps;
      }
      const arms = armsOf(step);
      if (step.branchCases?.length) {
        step.branchCases = step.branchCases.map((c, i) => ({ ...c, onTrue: prepend(instrumentBlock(c.onTrue), marker(arms[i], arms)) }));
        step.defaultCase = prepend(instrumentBlock(step.defaultCase), marker(arms[arms.length - 1], arms)) as Step['defaultCase'];
      } else if (step.abTestCases?.length) {
        step.abTestCases = step.abTestCases.map((c, i) => ({ ...c, onTrue: prepend(instrumentBlock(c.onTrue), marker(arms[i], arms)) }));
      } else if (step.condition || step.conditionExpression) {
        step.onTrue = prepend(instrumentBlock(step.onTrue), marker(arms[0], arms));
        step.onFalse = prepend(instrumentBlock(step.onFalse), marker(arms[1], arms));
      } else if (step.steps?.length) {
        step.steps = instrument(step.steps);
      }
      out.push(step);
      // A value row after each step that writes a watched variable (branching steps write none),
      // unless its traced rule set writes it.
      if (!arms.length) {
        for (const w of watch) {
          if (!writes(step, w) || writtenInside(ctx.ruleSetValues, inside, w)) continue;
          const isText = typeOf.get(lower(w)) === 'string';
          const name = signature.find((v) => same(v.name, w))!.name;
          out.push(assignmentStep(`Trace: value ${name}`, markerValues('value', name)), addRowStep(ctx, { name, isText }));
        }
      }
    }
    return out;
  };
  const instrumentBlock = (b: Step['onTrue'] | undefined): Step['onTrue'] | undefined => {
    if (!b) return b;
    if (Array.isArray(b)) return instrument(b);
    if ('steps' in b && Array.isArray(b.steps)) return { ...b, steps: instrument(b.steps) };
    return { steps: instrument([b as Step]) };
  };

  // One node: the grid starts with the decision row in it.
  const start: Array<[string, string, string]> = [
    [TRACE_OUTPUT, 'dataGrid', startGrid(decision.id, ctx.revisionId)],
    [KIND, 'string', 'decision'],
    [TRACE_LEVEL_INPUT, 'integer', String(options.level)],
  ];

  const steps = instrument(stripMarkers(decision.flow?.steps ?? []));
  return {
    ...decision,
    signature,
    flow: { ...decision.flow, steps: [assignmentStep(START_NAME, start), ...steps] },
  };
}

/**
 * The decision signature with the trace terms: the grid and the helpers as
 * outputs, and the level as a variable of its own (an input in decisions
 * traced by earlier builds becomes one).
 */
export function traceSignature(signature: readonly SignatureVar[]): SignatureVar[] {
  const want: Array<Pick<SignatureVar, 'name' | 'dataType' | 'direction'>> = [
    { name: TRACE_OUTPUT, dataType: 'dataGrid', direction: 'output' },
    { name: TRACE_LEVEL_INPUT, dataType: 'integer', direction: 'none' },
    { name: KIND, dataType: 'string', direction: 'output' },
    { name: ID, dataType: 'string', direction: 'output' },
    { name: REF, dataType: 'string', direction: 'output' },
    { name: VER, dataType: 'string', direction: 'output' },
    { name: REASON, dataType: 'string', direction: 'output' },
    { name: NUM, dataType: 'decimal', direction: 'output' },
    { name: CHR, dataType: 'string', direction: 'output' },
    { name: ROW, dataType: 'integer', direction: 'output' },
  ];
  const out = signature.map((v): SignatureVar => {
    const w = want.find((x) => same(x.name, v.name));
    if (!w) return v;
    // The grid stays an output (or in/out); the level is no input.
    if (same(w.name, TRACE_LEVEL_INPUT)) return { ...v, dataType: 'integer', direction: w.direction };
    if (same(w.name, TRACE_OUTPUT)) return { ...v, dataType: 'dataGrid', direction: v.direction === 'inOut' ? 'inOut' : 'output' };
    return v;
  });
  for (const w of want) if (!out.some((v) => same(v.name, w.name))) out.push({ id: '', ...w } as SignatureVar);
  return out;
}
