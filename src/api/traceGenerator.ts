// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The trace generator against SAS Intelligent Decisioning: read what a
 * decision would need (prepareTrace), then write the traced decision, the
 * traced rule set revisions and, when it is missing, the shared "Add trace
 * row" rule set (generateTrace). What the traced form looks like is decided
 * in src/utils/trace/generator.ts; this file only reads and writes.
 *
 * REST facts this relies on (checked on 4 December 2026):
 * - a new rule set revision is POSTed with the integral media type and the
 *   whole body; SID keeps the body sent (rules and signature) and locks the
 *   revision before it. That is also the only way to lock a revision: PUT
 *   ignores `locked` and PATCH may only rename;
 * - a rule is replaced by PUT with the rule's ETag;
 * - a new decision revision gets new step and case IDs, so the decision is
 *   traced after the revision exists, and written with PUT and its ETag,
 *   which keeps the IDs.
 */

import { sasViyaClient } from './client';
import { fetchAllPaginated } from './paginate';
import { invalidateRequestCache } from './requestCache';
import { decisionCacheKey, decisionUri } from './decisions';
import { getFolderByPath } from './folders';
import { invalidateRuleSetCache, type BusinessRule, type RuleSetDetail, type RuleSetSignatureTerm } from './rulesets';
import type { DecisionFlow } from '../types/sid';
import { ViyaApiError } from '../utils/apiErrors';
import {
  ADD_ROW_RULE_SET_NAME,
  ADD_ROW_SIGNATURE,
  ENTRY_RULE_NAME,
  SHARED_FOLDER_PATH,
  addRowRules,
  addRowSignatureProblems,
  analyseFlow,
  armKey,
  isEntryRule,
  isTraceOnlyRule,
  isValuesRule,
  valuesRuleVariables,
  ruleSetValuePlans,
  eligibleValuePlans,
  entryRule,
  importedEntryRule,
  withRuleTrace,
  isOrRule,
  ruleSetTermsToAdd,
  ruleTraceOf,
  traceFlow,
  traceRules,
  type FlowAnalysis,
  type FlowTraceOptions,
  type RuleTraceChoice,
} from '../utils/trace/generator';

const RULE_SET = 'application/vnd.sas.business.rule.set+json';
const RULE_SET_INTEGRAL = 'application/vnd.sas.business.rule.set.integral+json';
const RULE = 'application/vnd.sas.business.rule+json';
const DECISION = 'application/vnd.sas.decision+json';

interface Revision {
  id: string;
  majorRevision: number;
  minorRevision: number;
  locked?: boolean | null;
}

const label = (r: Pick<Revision, 'majorRevision' | 'minorRevision'>): string => `${r.majorRevision}.${r.minorRevision}`;

/** A copy without `links`, and without the empty IDs the generator leaves on new parts (SID assigns them). */
function forWrite<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (k, v) => (k === 'links' || (k === 'id' && v === '') ? undefined : v))) as T;
}

const etagOf = (headers: unknown): Record<string, string> => {
  const etag = (headers as Record<string, unknown> | undefined)?.etag;
  return typeof etag === 'string' ? { 'If-Match': etag } : {};
};

async function revisionsOf(kind: 'ruleSets' | 'flows', id: string): Promise<Revision[]> {
  const base = kind === 'ruleSets' ? `/businessRules/ruleSets/${id}` : `/decisions/flows/${id}`;
  return fetchAllPaginated<Revision>(`${base}/revisions`, { pageSize: 200 });
}

/** The revision with the given numbers: the current one, as the main resource does not carry its revision ID. */
async function currentRevisionId(kind: 'ruleSets' | 'flows', id: string, at: Pick<Revision, 'majorRevision' | 'minorRevision'>): Promise<string> {
  const match = (await revisionsOf(kind, id)).find((r) => r.majorRevision === at.majorRevision && r.minorRevision === at.minorRevision);
  if (!match) throw new Error(`Revision ${label(at)} could not be found.`);
  return match.id;
}

const writeAccess = (what: string) => (err: unknown) => {
  if (err instanceof ViyaApiError && err.status === 403) {
    throw new Error(`You have no write access to ${what}. Ask someone who has to run the generator, or for the access.`);
  }
  throw err;
};

/* ------------------------------------------------------------------ */
/*  The shared rule set                                                */
/* ------------------------------------------------------------------ */

export interface SharedRuleSetState {
  /** The rule set and the locked revision markers use; null when it does not exist yet. */
  found: { id: string; versionId: string; revision: string } | null;
  /** Why the existing one cannot be used, in words. */
  problems: string[];
  /** True when the folder is missing too (the generator creates both). */
  folderMissing: boolean;
}

async function findSharedRuleSet(): Promise<{ folderId: string | null; ruleSetId: string | null }> {
  const folder = await getFolderByPath(SHARED_FOLDER_PATH);
  if (!folder) return { folderId: null, ruleSetId: null };
  const members = await sasViyaClient.get<{ items?: Array<{ name: string; uri: string; contentType?: string }> }>(
    `/folders/folders/${encodeURIComponent(folder.id)}/members`,
    { params: { filter: `eq(name,'${ADD_ROW_RULE_SET_NAME}')`, limit: 20 }, headers: { Accept: 'application/json' } },
  );
  const hit = members.data.items?.find((m) => /\/businessRules\/ruleSets\//.test(m.uri));
  return { folderId: folder.id, ruleSetId: hit ? hit.uri.split('/').pop()! : null };
}

/** The shared rule set as it stands, without changing anything. */
export async function sharedRuleSetState(): Promise<SharedRuleSetState> {
  const { folderId, ruleSetId } = await findSharedRuleSet();
  if (!ruleSetId) return { found: null, problems: [], folderMissing: !folderId };
  const revisions = await revisionsOf('ruleSets', ruleSetId);
  const locked = revisions.filter((r) => r.locked).sort((a, b) => b.majorRevision - a.majorRevision || b.minorRevision - a.minorRevision)[0];
  const use = locked ?? revisions[revisions.length - 1];
  const detail = await sasViyaClient.get<RuleSetDetail>(`/businessRules/ruleSets/${ruleSetId}/revisions/${use.id}`, { headers: { Accept: RULE_SET } });
  const problems = addRowSignatureProblems(detail.data.signature);
  return { found: { id: ruleSetId, versionId: use.id, revision: label(use) }, problems, folderMissing: false };
}

/**
 * The shared rule set's locked revision, created first when it is missing.
 * Creating it means: the folder (if missing), the rule set, its three rules,
 * and one more revision so that the first one is locked.
 */
async function ensureSharedRuleSet(): Promise<{ id: string; name: string; versionId: string; created: boolean; revision: string }> {
  const state = await sharedRuleSetState();
  if (state.found) {
    if (state.problems.length) {
      throw new Error(`"${ADD_ROW_RULE_SET_NAME}" in ${SHARED_FOLDER_PATH} does not have the expected variables: ${state.problems.join('; ')}.`);
    }
    // An unlocked latest revision is locked by making the next one from it.
    const revisions = await revisionsOf('ruleSets', state.found.id);
    if (!revisions.some((r) => r.locked)) {
      await newRuleSetRevision(state.found.id, state.found.versionId, (body) => body).catch(writeAccess(SHARED_FOLDER_PATH));
    }
    return { id: state.found.id, name: ADD_ROW_RULE_SET_NAME, versionId: state.found.versionId, created: false, revision: state.found.revision };
  }

  let { folderId } = await findSharedRuleSet();
  if (!folderId) {
    const parent = await getFolderByPath('/Public');
    if (!parent) throw new Error('The /Public folder could not be found.');
    const made = await sasViyaClient
      .post<{ id: string }>(
        `/folders/folders?parentFolderUri=/folders/folders/${parent.id}`,
        { name: SHARED_FOLDER_PATH.split('/').pop(), type: 'folder' },
        { headers: { 'Content-Type': 'application/vnd.sas.content.folder+json', Accept: 'application/json' } },
      )
      .catch(writeAccess('/Public'));
    folderId = made.data.id;
  }
  const created = await sasViyaClient
    .post<RuleSetDetail>(
      `/businessRules/ruleSets?parentFolderUri=/folders/folders/${folderId}`,
      {
        name: ADD_ROW_RULE_SET_NAME,
        description:
          'Appends one row to decisionTrace for SAS MAS Scorer decision tracing. Shared by traced decisions: do not edit; the decisions use its locked revision.',
        ruleSetType: 'assignment',
        signature: ADD_ROW_SIGNATURE,
      },
      { headers: { 'Content-Type': RULE_SET, Accept: RULE_SET } },
    )
    .catch(writeAccess(SHARED_FOLDER_PATH));
  const id = created.data.id;
  for (const rule of addRowRules()) {
    await sasViyaClient.post(`/businessRules/ruleSets/${id}/rules`, forWrite(rule), { headers: { 'Content-Type': RULE, Accept: RULE } });
  }
  const first = await currentRevisionId('ruleSets', id, { majorRevision: created.data.majorRevision ?? 1, minorRevision: created.data.minorRevision ?? 0 });
  await newRuleSetRevision(id, first, (body) => body);
  return { id, name: ADD_ROW_RULE_SET_NAME, versionId: first, created: true, revision: `${created.data.majorRevision ?? 1}.${created.data.minorRevision ?? 0}` };
}

/* ------------------------------------------------------------------ */
/*  Rule set revisions                                                 */
/* ------------------------------------------------------------------ */

type RevisionBody = RuleSetDetail & { rules: BusinessRule[] };

async function readRevision(ruleSetId: string, revisionId: string): Promise<RevisionBody> {
  const base = `/businessRules/ruleSets/${ruleSetId}/revisions/${revisionId}`;
  const [detail, rules] = await Promise.all([
    sasViyaClient.get<RuleSetDetail>(base, { headers: { Accept: RULE_SET } }).then((r) => r.data),
    fetchAllPaginated<BusinessRule>(`${base}/rules`, { pageSize: 1000 }),
  ]);
  return { ...detail, rules };
}

/** A new minor revision built from `fromRevision`, changed by `edit`. Returns the new revision's ID and number. */
async function newRuleSetRevision(
  ruleSetId: string,
  fromRevision: string,
  edit: (body: RevisionBody) => RevisionBody,
): Promise<{ id: string; revision: string }> {
  const body = edit(await readRevision(ruleSetId, fromRevision));
  const made = await sasViyaClient.post<RuleSetDetail>(
    `/businessRules/ruleSets/${ruleSetId}/revisions?revisionType=minor`,
    forWrite(body),
    { headers: { 'Content-Type': RULE_SET_INTEGRAL, Accept: RULE_SET_INTEGRAL } },
  );
  return { id: made.data.id, revision: `${made.data.majorRevision}.${made.data.minorRevision}` };
}

/* ------------------------------------------------------------------ */
/*  Preparing                                                          */
/* ------------------------------------------------------------------ */

export interface RuleSetPlan {
  ruleSetId: string;
  name: string;
  /** The revision the decision's steps use. */
  fromId: string;
  /** The steps' versionId as the decision has it: null when they use the current revision. */
  stepVersionId: string | null;
  fromRevision: string;
  /** The rule set's latest revision, when the decision uses an older one. */
  latestRevision: string | null;
  /** orRule: an OR rule, traced as the rule above it (see isOrRule). */
  rules: Array<{ name: string; reason: string | null; figure: string | null; traceOnly: boolean; orRule: boolean }>;
  /** Scalar variables of the rule set, for a figure to go with a reason. */
  variables: Array<{ name: string; dataType: string }>;
  /**
   * Scalar output terms the rule set can write watched values from, in its
   * last rule; none for a rule set that is not an assignment rule set.
   */
  outputTerms: string[];
}

export interface TracePreparation {
  decision: DecisionFlow;
  analysis: FlowAnalysis;
  ruleSets: RuleSetPlan[];
  /** Rule sets left untraced, in words (steps on different revisions, or rules that could not be read). */
  skipped: string[];
  /** Steps that write trace rows by hand; the generator does not run while they are there. */
  blockers: string[];
  shared: SharedRuleSetState;
}

/** Everything the generator dialog shows before anything is written. */
export async function prepareTrace(decisionId: string): Promise<TracePreparation> {
  const decision = (await sasViyaClient.get<DecisionFlow>(decisionUri(decisionId), { headers: { Accept: DECISION } })).data;
  const analysis = analyseFlow(decision);
  const skipped: string[] = [];
  const blockers: string[] = [];
  // Watched variables a traced rule set writes itself: they have no marker in the decision.
  const watchedInside: string[] = [];

  const byRuleSet = new Map<string, { name: string; versions: Set<string | null> }>();
  for (const s of analysis.ruleSetSteps) {
    const entry = byRuleSet.get(s.ruleSetId) ?? { name: s.name, versions: new Set() };
    entry.versions.add(s.versionId);
    byRuleSet.set(s.ruleSetId, entry);
  }

  const ruleSets: RuleSetPlan[] = [];
  await Promise.all(
    [...byRuleSet].map(async ([ruleSetId, { name, versions }]) => {
      if (versions.size > 1) {
        skipped.push(`${name} is used at ${versions.size} different revisions in this decision, so it is not traced.`);
        return;
      }
      try {
        const current = (await sasViyaClient.get<RuleSetDetail>(`/businessRules/ruleSets/${ruleSetId}`, { headers: { Accept: RULE_SET } })).data;
        const revisions = await revisionsOf('ruleSets', ruleSetId);
        const latest = revisions.find((r) => r.majorRevision === current.majorRevision && r.minorRevision === current.minorRevision);
        const pinned = [...versions][0];
        const from = pinned ? revisions.find((r) => r.id === pinned) : latest;
        if (!from) {
          skipped.push(`The revision of ${name} the decision uses could not be found, so it is not traced.`);
          return;
        }
        const body = await readRevision(ruleSetId, from.id);
        const traceOnly = body.rules.length > 0 && body.rules.every((r) => isTraceOnlyRule(r) && !isEntryRule(r) && !isValuesRule(r));
        if (traceOnly) {
          blockers.push(`${name} only writes trace rows (a hand-made trace). Remove it from the decision first, or the two traces would mix.`);
          return;
        }
        for (const r of body.rules) if (isValuesRule(r)) watchedInside.push(...valuesRuleVariables(r));
        const scalar = (t: RuleSetSignatureTerm) =>
          !/^decisionTrace/i.test(t.name) && /^(decimal|integer|string|date|datetime|boolean)$/i.test(t.dataType);
        ruleSets.push({
          ruleSetId,
          name,
          fromId: from.id,
          stepVersionId: pinned,
          fromRevision: label(from),
          latestRevision: latest && latest.id !== from.id ? label(latest) : null,
          rules: body.rules
            .filter((r) => !isEntryRule(r) && !isValuesRule(r))
            .map((r) => ({ name: r.name, ...ruleTraceOf(r), traceOnly: isTraceOnlyRule(r), orRule: isOrRule(r) })),
          variables: (body.signature ?? []).filter(scalar).map((t) => ({ name: t.name, dataType: t.dataType })),
          outputTerms:
            (body.ruleSetType ?? 'assignment').toLowerCase() === 'assignment'
              ? (body.signature ?? []).filter((t) => scalar(t) && /out/i.test(t.direction ?? '')).map((t) => t.name)
              : [],
        });
      } catch (err) {
        skipped.push(`${name} could not be read (${err instanceof Error ? err.message : String(err)}), so it is not traced.`);
      }
    }),
  );
  ruleSets.sort((a, b) => a.name.localeCompare(b.name));
  const watched = [...analysis.watched];
  for (const w of watchedInside) if (!watched.some((x) => x.toLowerCase() === w.toLowerCase())) watched.push(w);

  const shared = await sharedRuleSetState();
  if (shared.found && shared.problems.length) {
    blockers.push(`"${ADD_ROW_RULE_SET_NAME}" in ${SHARED_FOLDER_PATH} does not have the expected variables: ${shared.problems.join('; ')}.`);
  }
  return { decision, analysis: { ...analysis, watched }, ruleSets, skipped, blockers, shared };
}

/* ------------------------------------------------------------------ */
/*  Generating                                                         */
/* ------------------------------------------------------------------ */

export interface GenerateRequest {
  decisionId: string;
  /** Change the current revision, or make a new minor or major one first. */
  mode: 'current' | 'minor' | 'major';
  options: FlowTraceOptions;
  /** The arm keys of the decision as prepared, in order: needed to carry arm reasons into a new revision. */
  armOrder?: readonly string[];
  /** Per rule set ID: rule name (lower case) → reason and figure. */
  ruleChoices: ReadonlyMap<string, ReadonlyMap<string, RuleTraceChoice>>;
  /** The rule sets to trace, as prepareTrace found them. */
  ruleSets: readonly RuleSetPlan[];
  onProgress?: (message: string) => void;
}

export interface GenerateResult {
  decisionRevision: string;
  shared: { created: boolean; revision: string };
  ruleSets: Array<{ name: string; from: string; to: string; foreign: string[] }>;
}

export async function generateTrace(req: GenerateRequest): Promise<GenerateResult> {
  // What was written before a failure, so the message can say it.
  const written: string[] = [];
  try {
    return await writeTrace(req, written);
  } catch (err) {
    if (written.length === 0) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `${message} Already written: ${written.join('; ')}. Nothing was published. ` +
        'Run Add tracing again with "Change the current version" to finish.',
      { cause: err },
    );
  }
}

async function writeTrace(req: GenerateRequest, written: string[]): Promise<GenerateResult> {
  const say = req.onProgress ?? (() => {});
  const url = decisionUri(req.decisionId);

  say(`Checking "${ADD_ROW_RULE_SET_NAME}" in ${SHARED_FOLDER_PATH}`);
  const shared = await ensureSharedRuleSet();

  if (req.mode !== 'current') {
    say(`Creating a new ${req.mode} revision of the decision`);
    const now = (await sasViyaClient.get<DecisionFlow>(url, { headers: { Accept: DECISION } })).data;
    const made = await sasViyaClient
      .post<DecisionFlow>(`${url}/revisions?revisionType=${req.mode}`, forWrite(now), { headers: { 'Content-Type': DECISION, Accept: DECISION } })
      .catch(writeAccess('this decision'));
    written.push(`version ${made.data.majorRevision}.${made.data.minorRevision} of the decision, without tracing yet`);
  }

  // Watched variables the traced rule sets write themselves (Values level).
  const watch = req.options.level >= 3 ? req.options.watch : [];
  const inside =
    watch.length > 0
      ? eligibleValuePlans(ruleSetValuePlans((await sasViyaClient.get<DecisionFlow>(url, { headers: { Accept: DECISION } })).data, watch), req.ruleSets)
      : new Map();
  const versions = new Map<string, { from: string | null; to: string }>();
  const done: GenerateResult['ruleSets'] = [];
  for (const plan of req.ruleSets) {
    say(`Tracing rule set ${plan.name}`);
    let foreign: string[] = [];
    const made = await newRuleSetRevision(plan.ruleSetId, plan.fromId, (body) => {
      const traced = traceRules(body.rules, plan.ruleSetId, 'pending', req.ruleChoices.get(plan.ruleSetId) ?? new Map(), inside.get(plan.ruleSetId) ?? []);
      foreign = traced.foreign;
      const signature: RuleSetSignatureTerm[] = [...(body.signature ?? []), ...ruleSetTermsToAdd(body.signature)];
      return { ...body, signature, rules: traced.rules };
    }).catch(writeAccess(`rule set ${plan.name}`));
    // The entry rule names the revision, known only now.
    const rules = await fetchAllPaginated<BusinessRule>(`/businessRules/ruleSets/${plan.ruleSetId}/rules`, { pageSize: 1000 });
    const entry = rules.find((r) => isEntryRule(r));
    if (entry) {
      const ruleUrl = `/businessRules/ruleSets/${plan.ruleSetId}/rules/${entry.id}`;
      const current = await sasViyaClient.get<BusinessRule>(ruleUrl, { headers: { Accept: RULE } });
      await sasViyaClient.put(ruleUrl, forWrite(entryRule(plan.ruleSetId, made.id, current.data)), {
        headers: { 'Content-Type': RULE, Accept: RULE, ...etagOf(current.headers) },
      });
    }
    written.push(`revision ${made.revision} of ${plan.name}`);
    versions.set(plan.ruleSetId, { from: plan.stepVersionId, to: made.id });
    done.push({ name: plan.name, from: plan.fromRevision, to: made.revision, foreign });
  }

  say('Writing the traced decision');
  const current = await sasViyaClient.get<DecisionFlow>(url, { headers: { Accept: DECISION } });
  const revisionId = await currentRevisionId('flows', req.decisionId, current.data);
  // A new revision has new step and case IDs: carry the arm reasons over by
  // position (the copy keeps the arms in the same order).
  let options = req.options;
  if (req.mode !== 'current' && req.armOrder) {
    const arms = analyseFlow(current.data).arms;
    if (arms.length === req.armOrder.length) {
      const moved = new Map<string, string>();
      req.armOrder.forEach((oldKey, i) => {
        const reason = req.options.armReasons.get(oldKey);
        if (reason !== undefined) moved.set(armKey(arms[i].branchStepId, arms[i].ref), reason);
      });
      options = { ...req.options, armReasons: moved };
    }
  }
  const traced = traceFlow(current.data, options, {
    revisionId,
    addRow: { id: shared.id, name: shared.name, versionId: shared.versionId },
    ruleSetVersions: versions,
    ruleSetValues: inside,
  });
  await sasViyaClient
    .put(url, forWrite(traced), { headers: { 'Content-Type': DECISION, Accept: DECISION, ...etagOf(current.headers) } })
    .catch(writeAccess('this decision'));

  invalidateRuleSetCache();
  invalidateRequestCache((key) => key.startsWith(decisionCacheKey(url)));
  return {
    decisionRevision: `${current.data.majorRevision}.${current.data.minorRevision}`,
    shared: { created: shared.created, revision: shared.revision },
    ruleSets: done,
  };
}

/* ------------------------------------------------------------------ */
/*  Rules Import: the trace actions written after the import           */
/* ------------------------------------------------------------------ */

export interface ImportedTraceResult {
  /** Rules that got the trace action now. */
  traced: number;
  /** Rules that had it already. */
  unchanged: number;
}

/** GET a rule for its ETag, then PUT the rule made from it. */
async function replaceRule(ruleSetId: string, ruleId: string, edit: (rule: BusinessRule) => BusinessRule | null): Promise<boolean> {
  const url = `/businessRules/ruleSets/${ruleSetId}/rules/${ruleId}`;
  const current = await sasViyaClient.get<BusinessRule>(url, { headers: { Accept: RULE } });
  const next = edit(current.data);
  if (!next) return false;
  await sasViyaClient.put(url, forWrite(next), { headers: { 'Content-Type': RULE, Accept: RULE, ...etagOf(current.headers) } });
  return true;
}

/**
 * The second half of Rules Import "Add trace actions", in the rule set's
 * current revision as the import left it: the entry rule (imported from
 * the CSV) gets the rule set's ID, and every other rule the generator's
 * trace action, written only from level 1. No new revision is made.
 */
export async function traceImportedRuleSet(ruleSetId: string, name: string, onRule?: (done: number, total: number) => void): Promise<ImportedTraceResult> {
  const rules = await fetchAllPaginated<BusinessRule>(`/businessRules/ruleSets/${ruleSetId}/rules`, { pageSize: 1000 });
  const entry = rules.find((r) => isEntryRule(r));
  if (!entry) throw new Error(`Rule set ${name} has no ${ENTRY_RULE_NAME} rule; it was not imported with the trace rows.`);
  const write = writeAccess(`rule set ${name}`);
  await replaceRule(ruleSetId, entry.id, (rule) => importedEntryRule(rule, ruleSetId)).catch(write);
  let traced = 0;
  let unchanged = 0;
  const others = rules.filter((r) => r !== entry);
  for (const [i, rule] of others.entries()) {
    onRule?.(i, others.length);
    if (await replaceRule(ruleSetId, rule.id, withRuleTrace).catch(write)) traced++;
    else unchanged++;
  }
  invalidateRuleSetCache();
  return { traced, unchanged };
}
