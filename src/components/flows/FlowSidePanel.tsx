// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import type { SidNodeData, Step, StepMapping, VariableAssignment } from '../../types/sid';
import { NODE_COLORS, NODE_TYPE_LABELS, CODE_TYPE_LABELS } from '../../flow/constants';
import { ruleSetViewOf } from '../../flow/ruleSetViewCache';
import { buildConditionExpression } from '../../utils/classify';
import { directionLabel } from '../../utils/direction';
import { buildDeepLink, buildRuleSetDeepLink, buildModelDeepLink, buildCustomObjectDeepLink } from '../../utils/deepLinks';
import { getSasViyaUrl } from '../../config';
import { getRuleSetBundle, getRuleSet, type RuleSetDetail, type RuleSetBundle } from '../../api/rulesets';
import type { RuleElementView } from '../../utils/ruleSetView';
import { getSidModel, type SidModelDetail } from '../../api/sidModels';
import { getCodeFileDetail, type CodeFileDetail } from '../../api/codeFiles';
import { getTreatmentDefinitionByRevision, getTreatmentGroupByUri, type TreatmentDefinitionDetail, type TreatmentGroupDetail } from '../../api/treatments';
import { getDecisionNodeType, type DecisionNodeTypeDetail } from '../../api/nodeTypes';
import { getSegmentationTree, type SegmentationTreeDetail, type SegTreeNode } from '../../api/segmentationTrees';
import {
  authTypeLabel, boundDecisionVariable, getRestApiDefinitionByUri,
  REST_API_DEFINITION_TYPE, type RestApiDefinitionDetail, type RestApiParam,
} from '../../api/restApiDefinitions';
import { Alert, Button, Loading, isAnyModalOpen } from '../common';
import FlowDeepLink from './FlowDeepLink';
import CollapsibleSection from './CollapsibleSection';
import { TraceVariableButton, VariableTraceSection, type TraceInfo } from './VariableTrace';

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function extractIdFromUri(uri: string): string {
  const parts = uri.split('/');
  return parts[parts.length - 1] ?? uri;
}

/** Map a SAS API URI to a deep-linkable asset type.
 *  Patterns use UUID boundary to avoid matching sub-resource paths
 *  (e.g. /decisions/flows/{id}/revisions/… should NOT match as a decision).
 *  Custom object step links are not deep-linkable. */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const URI_ASSET_MAP: [RegExp, string][] = [
  [new RegExp(`/decisions/flows/${UUID}$`), 'decision'],
  [new RegExp(`/decisions/codeFiles/${UUID}`), 'codeFile'],
  [new RegExp(`/decisions/ruleSets/${UUID}`), 'ruleset'],
  [new RegExp(`/decisions/treatmentGroups/${UUID}`), 'treatmentGroup'],
  [new RegExp(`/decisions/treatments/${UUID}`), 'treatment'],
  [new RegExp(`/decisions/segmentationTrees/${UUID}`), 'segmentationTree'],
  [new RegExp(`/modelRepository/models/${UUID}`), 'model'],
];

function buildDeepLinkFromUri(uri: string) {
  for (const [re, assetType] of URI_ASSET_MAP) {
    if (re.test(uri)) return buildDeepLink(assetType, uri);
  }
  return null;
}

function isTreatmentGroup(type?: string): boolean {
  return type === 'treatmentGroup';
}

function displayLength(length?: number, dataType?: string): string {
  if (length !== undefined && length !== null) return String(length);
  const t = (dataType ?? '').toLowerCase();
  if (t === 'decimal' || t === 'integer' || t === 'number' || t === 'numeric') return '8';
  return '100';
}

/**
 * The app-wide direction mapping (components.css): input = blue,
 * output = green, in/out = neutral. A temporary variable has no direction,
 * so it takes the plain default chip; its label ("temp") is what tells it
 * apart from in/out, never the colour alone.
 */
function directionBadgeClass(direction?: string): string {
  switch (direction) {
    case 'input': return 'sas-badge sas-badge--direction-input';
    case 'output': return 'sas-badge sas-badge--direction-output';
    case 'inOut': return 'sas-badge sas-badge--direction-both';
    default: return 'sas-badge sas-badge--default';
  }
}

/* ------------------------------------------------------------------ */
/*  Internal sub-components                                            */
/* ------------------------------------------------------------------ */

/**
 * Serialises the step only when its section is expanded — a branch step
 * carries its whole onTrue/onFalse subtree, so this is not free.
 */
function RawStepJson({ step }: { step: Step }) {
  return <pre className="flow-sp-code">{JSON.stringify(step, null, 2)}</pre>;
}

function VariableTable({ variables }: { variables: { name: string; direction?: string; dataType?: string; length?: number; description?: string }[] }) {
  if (!variables.length) return null;
  return (
    <table className="sas-table sas-table--compact flow-table--fixed">
      <thead className="sas-table__head">
        <tr>
          <th className="sas-table__th">Name</th>
          <th className="sas-table__th">Direction</th>
          <th className="sas-table__th">Type</th>
          <th className="sas-table__th">Length</th>
        </tr>
      </thead>
      <tbody>
        {variables.map((v, i) => (
          <tr className="sas-table__row" key={i}>
            <td className="sas-table__td">
              {v.name}
              {v.description && <span className="flow-sp-var-desc">{v.description}</span>}
            </td>
            <td className="sas-table__td">
              <span className={directionBadgeClass(v.direction)}>
                {directionLabel(v.direction)}
              </span>
            </td>
            <td className="sas-table__td">{v.dataType ?? ''}</td>
            <td className="sas-table__td">{displayLength(v.length, v.dataType)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Renders a template string with its {placeholders} highlighted. */
function TemplateText({ text }: { text: string }) {
  if (!text) return <>&mdash;</>;
  const parts = text.split(/(\{[^{}\s]+\})/g);
  return (
    <>
      {parts.map((part, i) =>
        /^\{[^{}\s]+\}$/.test(part)
          ? <span key={i} className="flow-sp-ph">{part}</span>
          : <span key={i}>{part}</span>,
      )}
    </>
  );
}

/** Query parameters / headers, with the decision variable each placeholder binds to. */
function ParamTable({ params, mappings }: { params: RestApiParam[]; mappings?: StepMapping[] }) {
  if (!params.length) return null;
  return (
    <table className="sas-table sas-table--compact flow-table--fixed">
      <thead className="sas-table__head">
        <tr>
          <th className="sas-table__th">Key</th>
          <th className="sas-table__th">Value</th>
          <th className="sas-table__th">Decision variable</th>
        </tr>
      </thead>
      <tbody>
        {params.map((p, i) => {
          const bound = boundDecisionVariable(p.value, mappings);
          return (
            <tr className="sas-table__row" key={i}>
              <td className="sas-table__td">
                {p.key}
                {p.description && <span className="flow-sp-var-desc">{p.description}</span>}
              </td>
              <td className="sas-table__td"><TemplateText text={p.value ?? ''} /></td>
              <td className="sas-table__td">{bound ?? '\u2014'}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** One condition or action, with its kind and any lookup table or list it reads. */
function RuleElement({ element, lead }: { element: RuleElementView; lead: string }) {
  return (
    <div className={`flow-sp-rule__line${element.invalid ? ' flow-sp-rule__line--invalid' : ''}`}>
      <span className="flow-sp-rule__lead">{lead}</span>
      <span className="flow-sp-rule__expr">{element.text || '—'}</span>
      <span className="flow-sp-rule__kind">{element.kind}</span>
      {element.reference && (
        <span className="flow-sp-rule__ref" title={element.reference.id}>
          {element.reference.kind === 'list' ? 'list' : 'lookup'} {element.reference.name}
        </span>
      )}
      {element.invalid && element.message && (
        <span className="flow-sp-rule__msg">{element.message}</span>
      )}
    </div>
  );
}

/**
 * A rule set is an ordered if / else if / else chain. Rules arrive in execution
 * order and conditions within a rule are ANDed.
 */
function RuleChain({ bundle, mappings, tracedVariable, onTraceVariable }: {
  bundle: RuleSetBundle;
  /** The step's mappings: rule set terms are traced as the decision variables they map to. */
  mappings?: StepMapping[];
  tracedVariable?: string | null;
  onTraceVariable?: (name: string) => void;
}) {
  const view = ruleSetViewOf(bundle);
  const terms = (names: string[]) => {
    if (!onTraceVariable) return names.join(', ');
    return (
      <span className="flow-trace-var-list">
        {names.map((term) => {
          const key = term.toLowerCase();
          const target = mappings?.find((m) => (m.stepTermName ?? '').toLowerCase() === key)?.targetDecisionTermName ?? term;
          return (
            <TraceVariableButton
              key={term}
              name={target}
              traced={tracedVariable}
              onTrace={onTraceVariable}
            />
          );
        })}
      </span>
    );
  };

  return (
    <>
      {view.invalidCount > 0 && (
        <div className="flow-sp-rule-alert">
          <Alert
            variant="error"
            title={`${view.invalidCount} element${view.invalidCount === 1 ? '' : 's'} reported invalid`}
          >
            {view.issues.map((issue, i) => (
              <div key={i} className="flow-sp-rule-alert__item">
                {issue.message}
                <span className="flow-sp-rule-alert__rules">
                  {issue.rules.join(', ')}
                </span>
              </div>
            ))}
          </Alert>
        </div>
      )}

      {(view.reads.length > 0 || view.writes.length > 0) && (
        <>
          <h5 className="flow-side-panel__section-title">Term usage</h5>
          {view.reads.length > 0 && (
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Reads:</span>
              <span className="flow-sp-detail__value">{terms(view.reads)}</span>
            </div>
          )}
          {view.writes.length > 0 && (
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Writes:</span>
              <span className="flow-sp-detail__value">{terms(view.writes)}</span>
            </div>
          )}
        </>
      )}

      {view.references.length > 0 && (
        <>
          <h5 className="flow-side-panel__section-title">Lookup tables &amp; lists</h5>
          {view.references.map((ref, i) => (
            <div key={i} className="flow-sp-detail">
              <span className="flow-sp-detail__label">
                {ref.kind === 'list' ? 'List:' : 'Lookup:'}
              </span>
              <span className="flow-sp-detail__value">
                {ref.name}
                <span className="flow-sp-rule-alert__rules">{ref.usedBy.join(', ')}</span>
              </span>
            </div>
          ))}
        </>
      )}

      <h5 className="flow-side-panel__section-title">Rules ({view.rules.length})</h5>
      {view.rules.map((rule) => (
        <div
          key={rule.id ?? rule.sequence}
          className={`flow-sp-card flow-sp-rule${rule.invalidCount > 0 ? ' flow-sp-rule--invalid' : ''}`}
        >
          <div className="flow-sp-card__title">
            <span className="flow-sp-rule__seq">{rule.sequence}</span>
            {rule.name}
            {rule.tracked && <span className="flow-sp-rule__tracked">tracked</span>}
          </div>
          {rule.description && (
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Description:</span>
              <span className="flow-sp-detail__value">{rule.description}</span>
            </div>
          )}
          {rule.conditions.map((condition, i) => (
            <RuleElement key={`c${i}`} element={condition} lead={i === 0 ? rule.keyword : 'AND'} />
          ))}
          {rule.conditions.length === 0 && rule.keyword === 'ELSE' && (
            <div className="flow-sp-rule__line">
              <span className="flow-sp-rule__lead">ELSE</span>
            </div>
          )}
          {rule.actions.map((action, i) => (
            <RuleElement key={`a${i}`} element={action} lead={i === 0 ? 'THEN' : 'AND'} />
          ))}
        </div>
      ))}
    </>
  );
}

/** Splits and leaves below a tree node, counted without rendering them. */
function countTree(node: SegTreeNode | undefined): { splits: number; leaves: number } {
  const counts = { splits: 0, leaves: 0 };
  const visit = (n: SegTreeNode) => {
    counts.splits += 1;
    for (const vn of n.valueNodes ?? []) {
      if (vn.next) visit(vn.next);
      else counts.leaves += 1;
    }
  };
  if (node) visit(node);
  return counts;
}

/* ------------------------------------------------------------------ */
/*  Main component                                                     */
/* ------------------------------------------------------------------ */

interface FlowSidePanelProps {
  /** The node whose details are shown; null shows only the variable trace. */
  nodeData: SidNodeData | null;
  /** Its id in the diagram, so the trace's jump list can mark it. */
  nodeId?: string | null;
  /** Definitions already fetched by the page, keyed by step revision URI. */
  restApiCache?: Map<string, RestApiDefinitionDetail>;
  /** Rule sets already fetched by the page, keyed by rule set id. */
  ruleSetCache?: Map<string, RuleSetBundle>;
  /** The Close button. */
  onClose: () => void;
  /** Escape; defaults to onClose. The page clears a trace first. */
  onEscape?: () => void;
  onViewCode?: (href: string, language: string) => void;
  /** The variable traced now, with its jump lists. */
  trace?: TraceInfo | null;
  /** Start or stop tracing a variable (the panel's variable names are toggles). */
  onTraceVariable?: (name: string) => void;
  onClearTrace?: () => void;
  onJumpToNode?: (id: string) => void;
}

/** Stands in for the node while only the trace is shown: every node section renders nothing. */
const NO_NODE: SidNodeData = { label: '', nodeType: 'unknown' };

export default function FlowSidePanel({
  nodeData: selectedNode, nodeId, restApiCache, ruleSetCache, onClose, onEscape, onViewCode,
  trace, onTraceVariable, onClearTrace, onJumpToNode,
}: FlowSidePanelProps) {
  const nodeData = selectedNode ?? NO_NODE;
  const tracedVariable = trace?.variable ?? null;
  /** A variable name: a trace toggle when the page traces, plain text otherwise. */
  const varName = (name: string) => (onTraceVariable
    ? <TraceVariableButton name={name} traced={tracedVariable} onTrace={onTraceVariable} />
    : name);
  const [ruleSetBundle, setRuleSetBundle] = useState<RuleSetBundle | null>(null);
  const [modelDetail, setModelDetail] = useState<SidModelDetail | null>(null);
  const [codeFileDetail, setCodeFileDetail] = useState<CodeFileDetail | null>(null);
  const [codeFileHref, setCodeFileHref] = useState<string>('');
  const [treatmentDefs, setTreatmentDefs] = useState<TreatmentDefinitionDetail[]>([]);
  const [treatmentEligibilityRuleSets, setTreatmentEligibilityRuleSets] = useState<Map<string, RuleSetDetail>>(new Map());
  const [treatmentGroup, setTreatmentGroup] = useState<TreatmentGroupDetail | null>(null);
  const [nodeTypeDetail, setNodeTypeDetail] = useState<DecisionNodeTypeDetail | null>(null);
  const [segTreeDetail, setSegTreeDetail] = useState<SegmentationTreeDetail | null>(null);
  const [restApiDetail, setRestApiDetail] = useState<RestApiDefinitionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  // Escape closes the panel — unless a modal (code viewer) is open above it,
  // in which case the modal owns the key and the panel must stay put.
  useEffect(() => {
    const handleEscape = onEscape ?? onClose;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isAnyModalOpen()) return;
      handleEscape();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, onEscape]);

  const step = nodeData.step;
  const colors = NODE_COLORS[nodeData.nodeType] ?? NODE_COLORS.unknown;

  /* ---- useEffect 1: Fetch details based on step type ---- */
  useEffect(() => {
    if (!step) {
      // Only the trace is shown now: drop the last node's details.
      setRuleSetBundle(null);
      setModelDetail(null);
      setCodeFileDetail(null);
      setCodeFileHref('');
      setTreatmentDefs([]);
      setTreatmentGroup(null);
      setNodeTypeDetail(null);
      setSegTreeDetail(null);
      setRestApiDetail(null);
      setErrors([]);
      setLoading(false);
      return;
    }

    const currentStep = step;
    const errs: string[] = [];
    let cancelled = false;

    async function fetchAll() {
      setLoading(true);
      setErrors([]);
      setRuleSetBundle(null);
      setModelDetail(null);
      setCodeFileDetail(null);
      setCodeFileHref('');
      setTreatmentDefs([]);
      setTreatmentEligibilityRuleSets(new Map());
      setTreatmentGroup(null);
      setNodeTypeDetail(null);
      setSegTreeDetail(null);
      setRestApiDetail(null);

      try {
        // Rule Set
        if (currentStep.ruleset?.id) {
          try {
            const bundle = ruleSetCache?.get(currentStep.ruleset.id)
              ?? await getRuleSetBundle(currentStep.ruleset.id);
            if (!cancelled) setRuleSetBundle(bundle);
          } catch (e) {
            errs.push(`Rule set: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        // Model
        if (currentStep.model?.id) {
          try {
            const detail = await getSidModel(currentStep.model.id);
            if (!cancelled) setModelDetail(detail);
          } catch (e) {
            errs.push(`Model: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        // Code file
        const codeFileLink = currentStep.links?.find(
          (l) => l.rel === 'decisionCodeFile' || l.rel === 'revisions',
        );
        const isCodeType = currentStep.customObject?.type && CODE_TYPE_LABELS[currentStep.customObject.type];
        if (codeFileLink || isCodeType) {
          try {
            const href = codeFileLink?.href ?? codeFileLink?.uri ?? currentStep.customObject?.uri ?? '';
            if (href) {
              const detail = await getCodeFileDetail(href);
              if (!cancelled) {
                setCodeFileDetail(detail);
                setCodeFileHref(href);
              }
            }
          } catch (e) {
            errs.push(`Code file: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        // Decision node type (from step links)
        const dntLink = currentStep.links?.find((l) => l.rel === 'decisionNodeType');
        if (dntLink) {
          try {
            const id = extractIdFromUri(dntLink.href || dntLink.uri);
            const detail = await getDecisionNodeType(id);
            if (!cancelled) setNodeTypeDetail(detail);
          } catch (e) {
            errs.push(`Node type: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        // Treatment group
        if (isTreatmentGroup(currentStep.customObject?.type)) {
          try {
            const group = await getTreatmentGroupByUri(currentStep.customObject!.uri);
            if (!cancelled) setTreatmentGroup(group);

            if (group.members?.length) {
              const defs: TreatmentDefinitionDetail[] = [];
              const eligRuleSets = new Map<string, RuleSetDetail>();

              await Promise.all(
                group.members.map(async (member) => {
                  try {
                    const def = member.definitionRevisionId
                      ? await getTreatmentDefinitionByRevision(member.definitionId, member.definitionRevisionId)
                      : await getTreatmentDefinitionByRevision(member.definitionId, member.definitionId);
                    defs.push(def);

                    if (def.eligibility?.ruleSetUri) {
                      try {
                        const rsId = extractIdFromUri(def.eligibility.ruleSetUri);
                        const rs = await getRuleSet(rsId);
                        eligRuleSets.set(def.id, rs);
                      } catch { /* eligibility rule set not critical */ }
                    }
                  } catch (e) {
                    errs.push(`Treatment ${member.definitionName ?? member.definitionId}: ${e instanceof Error ? e.message : String(e)}`);
                  }
                }),
              );

              if (!cancelled) {
                setTreatmentDefs(defs);
                setTreatmentEligibilityRuleSets(eligRuleSets);
              }
            }
          } catch (e) {
            errs.push(`Treatment group: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        // REST API definition (customObject.uri is the revision URI)
        if (currentStep.customObject?.type === REST_API_DEFINITION_TYPE) {
          const uri = currentStep.customObject.uri;
          const cached = restApiCache?.get(uri);
          if (cached) {
            if (!cancelled) setRestApiDetail(cached);
          } else {
            try {
              const detail = await getRestApiDefinitionByUri(uri);
              if (!cancelled) setRestApiDetail(detail);
            } catch (e) {
              errs.push(`REST API definition: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
        }

        // Segmentation tree
        if (currentStep.customObject?.type === 'segmentationTree') {
          try {
            const detail = await getSegmentationTree(currentStep.customObject.uri);
            if (!cancelled) setSegTreeDetail(detail);
          } catch (e) {
            errs.push(`Segmentation tree: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      } finally {
        if (!cancelled) {
          setErrors(errs);
          setLoading(false);
        }
      }
    }

    fetchAll();
    return () => { cancelled = true; };
  }, [step, restApiCache, ruleSetCache]);

  /* ---- useEffect 2: Check for decisionNodeType after codeFileDetail loads ---- */
  useEffect(() => {
    if (!codeFileDetail?.links) return;

    const dntLink = codeFileDetail.links.find((l) => l.rel === 'decisionNodeType');
    if (!dntLink) return;

    let cancelled = false;
    (async () => {
      try {
        const id = extractIdFromUri(dntLink.href || dntLink.uri);
        const detail = await getDecisionNodeType(id);
        if (!cancelled) setNodeTypeDetail(detail);
      } catch {
        /* non-critical */
      }
    })();
    return () => { cancelled = true; };
  }, [codeFileDetail]);

  /* ---- Derived values ---- */
  const conditionExpr = step ? buildConditionExpression(step) : '';
  const codeLanguage = step?.customObject?.type ? (CODE_TYPE_LABELS[step.customObject.type] ?? '') : '';
  const ruleSetDetail = ruleSetBundle?.detail ?? null;

  /* ---- JSX ---- */
  return (
    <div className="flow-side-panel">
      <button
        type="button"
        className="flow-side-panel__close"
        onClick={onClose}
        title={selectedNode ? 'Close node details' : 'Close and clear the trace'}
      >
        <span aria-hidden="true">&#x2715;</span> Close
      </button>
      {/* Header */}
      {selectedNode ? (
        <div
          className="flow-side-panel__header"
          style={{ backgroundColor: colors.bg, borderBottomColor: colors.border }}
        >
          <span
            className="flow-side-panel__type-badge"
            style={{ backgroundColor: colors.badge, color: 'var(--sas-white)' }}
          >
            {NODE_TYPE_LABELS[nodeData.nodeType] ?? nodeData.nodeType}
          </span>
          <div className="flow-side-panel__title">{nodeData.label}</div>
          {step?.customObject?.name && step.customObject.name !== nodeData.label && (
            <div className="flow-side-panel__subtitle">{step.customObject.name}</div>
          )}
        </div>
      ) : (
        <div className="flow-side-panel__header flow-side-panel__header--trace">
          <div className="flow-side-panel__title">Variable trace</div>
          <div className="flow-side-panel__subtitle">Select a node below or in the diagram for its details.</div>
        </div>
      )}

      {/* Scrollable content */}
      <div className="flow-side-panel__content">
        {trace && onClearTrace && onJumpToNode && (
          <VariableTraceSection trace={trace} selectedId={nodeId} onJump={onJumpToNode} onClear={onClearTrace} />
        )}

        {loading && <Loading size="small" message="Loading details..." />}

        {errors.length > 0 && (
          <div className="flow-side-panel__alert">
            <Alert variant="error" title="Some details could not be loaded">
              <ul className="flow-side-panel__error-list">
                {errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </Alert>
          </div>
        )}

        {/* ---- Asset Descriptions ---- */}

        {/* Condition expression */}
        {(nodeData.nodeType === 'condition' || nodeData.nodeType === 'cond_expr') && conditionExpr && (
          <CollapsibleSection title="Condition">
            <div className="flow-sp-code">{conditionExpr}</div>
          </CollapsibleSection>
        )}

        {/* A/B Test */}
        {step?.abTestCases && step.abTestCases.length > 0 && (
          <CollapsibleSection title="A/B Test">
            {step.abTestType && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Type:</span>
                <span className="flow-sp-detail__value">{step.abTestType}</span>
              </div>
            )}
            {step.abTestCases.map((tc) => (
              <div key={tc.id} className="flow-sp-card">
                <div className="flow-sp-card__title">
                  {tc.label ?? tc.id}
                  {tc.role && (
                    <span className={`flow-sp-badge flow-sp-badge--${tc.role === 'champion' ? 'champion' : 'challenger'}`}>
                      {tc.role}
                    </span>
                  )}
                </div>
                {tc.percent !== undefined && (
                  <div className="flow-sp-detail">
                    <span className="flow-sp-detail__label">Percent:</span>
                    <span className="flow-sp-detail__value">{tc.percent}%</span>
                  </div>
                )}
              </div>
            ))}
          </CollapsibleSection>
        )}

        {/* Parallel Process */}
        {step?.nodes && step.nodes.length > 0 && (
          <CollapsibleSection title="Parallel Nodes">
            {step.nodes.map((pn) => (
              <div key={pn.id} className="flow-sp-card">
                <div className="flow-sp-card__title">{pn.name}</div>
                {pn.uri && (
                  <div className="flow-sp-detail">
                    <span className="flow-sp-detail__label">URI:</span>
                    <span className="flow-sp-detail__value">{pn.uri}</span>
                  </div>
                )}
              </div>
            ))}
          </CollapsibleSection>
        )}

        {/* Record Contact */}
        {step?.recordContact && (
          <CollapsibleSection title="Record Contact">
            {step.recordContact.name && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Name:</span>
                <span className="flow-sp-detail__value">{step.recordContact.name}</span>
              </div>
            )}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Rule Fired Tracking:</span>
              <span className="flow-sp-detail__value">{step.recordContact.ruleFiredTracking ? 'Yes' : 'No'}</span>
            </div>
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Path Tracking:</span>
              <span className="flow-sp-detail__value">{step.recordContact.pathTracking ? 'Yes' : 'No'}</span>
            </div>
            {step.recordContact.responseTrackingVariableName && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Response Tracking Variable:</span>
                <span className="flow-sp-detail__value">{step.recordContact.responseTrackingVariableName}</span>
              </div>
            )}
            {step.recordContact.treatmentDatagridTerm && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Treatment Datagrid Term:</span>
                <span className="flow-sp-detail__value">{step.recordContact.treatmentDatagridTerm}</span>
              </div>
            )}
            {step.recordContact.channelTerm && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Channel Term:</span>
                <span className="flow-sp-detail__value">{step.recordContact.channelTerm}</span>
              </div>
            )}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Exclude from Contact Aggregation:</span>
              <span className="flow-sp-detail__value">{step.recordContact.excludeFromContactAggregation ? 'Yes' : 'No'}</span>
            </div>
          </CollapsibleSection>
        )}

        {/* Segmentation Tree */}
        {segTreeDetail && (
          <CollapsibleSection title="Segmentation Tree">
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Name:</span>
              <span className="flow-sp-detail__value">{segTreeDetail.name}</span>
            </div>
            {segTreeDetail.description && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Description:</span>
                <span className="flow-sp-detail__value">{segTreeDetail.description}</span>
              </div>
            )}
            {segTreeDetail.majorRevision !== undefined && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Version:</span>
                <span className="flow-sp-detail__value">{segTreeDetail.majorRevision}.{segTreeDetail.minorRevision ?? 0}</span>
              </div>
            )}
            {(() => {
              // A large tree has thousands of nodes; the explorer page is
              // where it is navigated, so the panel only counts them.
              const counts = countTree(segTreeDetail.node);
              const treeId = step?.customObject?.uri.match(/segmentationTrees\/([0-9a-f-]{36})/i)?.[1];
              return (
                <>
                  <div className="flow-sp-detail">
                    <span className="flow-sp-detail__label">Size:</span>
                    <span className="flow-sp-detail__value">
                      {counts.splits.toLocaleString()} splits · {counts.leaves.toLocaleString()} paths · {(segTreeDetail.outcomes?.length ?? 0).toLocaleString()} outcomes
                    </span>
                  </div>
                  {treeId && (
                    <Link className="sas-button sas-button--secondary sas-button--small flow-sp-explore" to={`/segmentation-trees/${treeId}`}>
                      Open in Segmentation Tree Explorer
                    </Link>
                  )}
                </>
              );
            })()}
            {segTreeDetail.booleanExpressions && segTreeDetail.booleanExpressions.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Boolean Expressions</h5>
                {segTreeDetail.booleanExpressions.map((be, i) => (
                  <div key={i} className="flow-sp-card">
                    <div className="flow-sp-card__title">{be.name}</div>
                    <div className="flow-sp-code">{be.expression}</div>
                  </div>
                ))}
              </>
            )}
            {segTreeDetail.signature && segTreeDetail.signature.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Signature</h5>
                <VariableTable variables={segTreeDetail.signature} />
              </>
            )}
          </CollapsibleSection>
        )}

        {/* Code File */}
        {codeFileDetail && (
          <CollapsibleSection title="Code File">
            {onViewCode && codeFileHref && (
              <Button
                variant="primary"
                size="small"
                className="flow-sp-view-code-btn"
                onClick={() => onViewCode(codeFileHref, codeLanguage || 'text')}
              >
                View Full Code
              </Button>
            )}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Name:</span>
              <span className="flow-sp-detail__value">{codeFileDetail.name ?? '—'}</span>
            </div>
            {codeFileDetail.description && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Description:</span>
                <span className="flow-sp-detail__value">{codeFileDetail.description}</span>
              </div>
            )}
            {codeFileDetail.type && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Type:</span>
                <span className="flow-sp-detail__value">{CODE_TYPE_LABELS[codeFileDetail.type] ?? codeFileDetail.type}</span>
              </div>
            )}
            {codeFileDetail.status && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Status:</span>
                <span className="flow-sp-detail__value">{codeFileDetail.status}</span>
              </div>
            )}
            {codeFileDetail.majorRevision !== undefined && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Version:</span>
                <span className="flow-sp-detail__value">{codeFileDetail.majorRevision}.{codeFileDetail.minorRevision ?? 0}</span>
              </div>
            )}
            {codeFileDetail.signature && codeFileDetail.signature.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Signature</h5>
                <VariableTable variables={codeFileDetail.signature} />
              </>
            )}
          </CollapsibleSection>
        )}

        {/* REST API definition */}
        {restApiDetail && (
          <CollapsibleSection title="REST API">
            {(() => {
              // Deep-link from the step URI: its first UUID is the definition id.
              // restApiDetail.id is the revision id when fetched by revision URI.
              const uri = step?.customObject?.uri;
              const link = uri ? buildDeepLink('restApiDefinition', uri) : null;
              return link ? <FlowDeepLink url={link.url} label={link.label} /> : null;
            })()}
            <div className="flow-sp-rest-call">
              <span className={`flow-sp-method flow-sp-method--${(restApiDetail.method ?? '').toLowerCase()}`}>
                {restApiDetail.method ?? '\u2014'}
              </span>
              <code className="flow-sp-rest-uri">
                <TemplateText text={restApiDetail.uriTemplate ?? ''} />
              </code>
            </div>
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Name:</span>
              <span className="flow-sp-detail__value">{restApiDetail.name}</span>
            </div>
            {restApiDetail.description && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Description:</span>
                <span className="flow-sp-detail__value">{restApiDetail.description}</span>
              </div>
            )}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Authorization:</span>
              <span className="flow-sp-detail__value">
                {authTypeLabel(restApiDetail.authorization?.authorizationType)}
              </span>
            </div>
            {restApiDetail.majorRevision !== undefined && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Version:</span>
                <span className="flow-sp-detail__value">
                  {restApiDetail.majorRevision}.{restApiDetail.minorRevision ?? 0}
                  {restApiDetail.locked ? ' (locked)' : ''}
                </span>
              </div>
            )}
            {restApiDetail.folderType === 'trashFolder' && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Status:</span>
                <span className="flow-sp-detail__value flow-sp-detail__value--invalid">
                  Definition is in the trash
                </span>
              </div>
            )}

            {restApiDetail.queryParams && restApiDetail.queryParams.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Query Parameters</h5>
                <ParamTable params={restApiDetail.queryParams} mappings={step?.mappings} />
              </>
            )}
            {restApiDetail.requestHeaders && restApiDetail.requestHeaders.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Request Headers</h5>
                <ParamTable params={restApiDetail.requestHeaders} mappings={step?.mappings} />
              </>
            )}
            {restApiDetail.responseHeaders && restApiDetail.responseHeaders.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Response Headers</h5>
                <ParamTable params={restApiDetail.responseHeaders} mappings={step?.mappings} />
              </>
            )}
            {restApiDetail.requestBody && restApiDetail.requestBody.trim() !== '' && (
              <>
                <h5 className="flow-side-panel__section-title">
                  Request Body{restApiDetail.requestBodyFormat ? ` (${restApiDetail.requestBodyFormat})` : ''}
                </h5>
                <div className="flow-sp-code">{restApiDetail.requestBody}</div>
              </>
            )}
            {restApiDetail.signature && restApiDetail.signature.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Signature</h5>
                <VariableTable variables={restApiDetail.signature} />
              </>
            )}
          </CollapsibleSection>
        )}

        {/* Sub-Decision */}
        {nodeData.subDecisionId && (
          <CollapsibleSection title="Sub-Decision">
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Decision ID:</span>
              <span className="flow-sp-detail__value">{nodeData.subDecisionId}</span>
            </div>
            {(() => {
              const link = buildDeepLink('decision', nodeData.subDecisionId);
              return link ? <FlowDeepLink url={link.url} label={link.label} /> : null;
            })()}
          </CollapsibleSection>
        )}

        {/* Rule Set */}
        {ruleSetDetail && (
          <CollapsibleSection title="Rule Set">
            {(() => {
              const link = buildRuleSetDeepLink(ruleSetDetail.id);
              return link ? <FlowDeepLink url={link.url} label={link.label} /> : null;
            })()}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Name:</span>
              <span className="flow-sp-detail__value">{ruleSetDetail.name}</span>
            </div>
            {ruleSetDetail.description && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Description:</span>
                <span className="flow-sp-detail__value">{ruleSetDetail.description}</span>
              </div>
            )}
            {ruleSetDetail.ruleSetType && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Type:</span>
                <span className="flow-sp-detail__value">{ruleSetDetail.ruleSetType}</span>
              </div>
            )}
            {ruleSetDetail.majorRevision !== undefined && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Version:</span>
                <span className="flow-sp-detail__value">{ruleSetDetail.majorRevision}.{ruleSetDetail.minorRevision ?? 0}</span>
              </div>
            )}
            {ruleSetDetail.status && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Status:</span>
                <span className="flow-sp-detail__value">{ruleSetDetail.status}</span>
              </div>
            )}
            {ruleSetDetail.signature && ruleSetDetail.signature.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Signature</h5>
                <VariableTable variables={ruleSetDetail.signature} />
              </>
            )}
            {ruleSetBundle && ruleSetBundle.rules.length > 0 && (
              <RuleChain
                bundle={ruleSetBundle}
                mappings={step?.mappings}
                tracedVariable={tracedVariable}
                onTraceVariable={onTraceVariable}
              />
            )}
          </CollapsibleSection>
        )}

        {/* Model */}
        {modelDetail && (
          <CollapsibleSection title="Model">
            {(() => {
              const link = buildModelDeepLink(modelDetail.id);
              return link ? <FlowDeepLink url={link.url} label={link.label} /> : null;
            })()}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Name:</span>
              <span className="flow-sp-detail__value">{modelDetail.name}</span>
            </div>
            {modelDetail.description && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Description:</span>
                <span className="flow-sp-detail__value">{modelDetail.description}</span>
              </div>
            )}
            {modelDetail.algorithm && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Algorithm:</span>
                <span className="flow-sp-detail__value">{modelDetail.algorithm}</span>
              </div>
            )}
            {modelDetail.tool && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Tool:</span>
                <span className="flow-sp-detail__value">{modelDetail.tool}{modelDetail.toolVersion ? ` (${modelDetail.toolVersion})` : ''}</span>
              </div>
            )}
            {modelDetail.scoreCodeType && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Score Code Type:</span>
                <span className="flow-sp-detail__value">{modelDetail.scoreCodeType}</span>
              </div>
            )}
            {modelDetail.targetVariable && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Target Variable:</span>
                <span className="flow-sp-detail__value">{modelDetail.targetVariable}</span>
              </div>
            )}
            {modelDetail.function && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Function:</span>
                <span className="flow-sp-detail__value">{modelDetail.function}</span>
              </div>
            )}
            {modelDetail.champion !== undefined && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Champion:</span>
                <span className={`flow-sp-badge flow-sp-badge--${modelDetail.champion ? 'champion' : 'challenger'}`}>
                  {modelDetail.champion ? 'Yes' : 'No'}
                </span>
              </div>
            )}
            {modelDetail.projectName && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Project:</span>
                <span className="flow-sp-detail__value">{modelDetail.projectName}{modelDetail.projectVersionName ? ` v${modelDetail.projectVersionName}` : ''}</span>
              </div>
            )}
            {modelDetail.inputVariables && modelDetail.inputVariables.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Input Variables ({modelDetail.inputVariables.length})</h5>
                <table className="sas-table sas-table--compact">
                  <thead className="sas-table__head">
                    <tr>
                      <th className="sas-table__th">Name</th>
                      <th className="sas-table__th">Role</th>
                      <th className="sas-table__th">Type</th>
                      <th className="sas-table__th">Length</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modelDetail.inputVariables.map((v, i) => (
                      <tr className="sas-table__row" key={i}>
                        <td className="sas-table__td">
                          {v.name}
                          {v.description && <span className="flow-sp-var-desc">{v.description}</span>}
                        </td>
                        <td className="sas-table__td">{v.role ?? ''}</td>
                        <td className="sas-table__td">{v.type ?? ''}</td>
                        <td className="sas-table__td">{displayLength(v.length, v.type)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {modelDetail.outputVariables && modelDetail.outputVariables.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Output Variables ({modelDetail.outputVariables.length})</h5>
                <table className="sas-table sas-table--compact">
                  <thead className="sas-table__head">
                    <tr>
                      <th className="sas-table__th">Name</th>
                      <th className="sas-table__th">Role</th>
                      <th className="sas-table__th">Type</th>
                      <th className="sas-table__th">Length</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modelDetail.outputVariables.map((v, i) => (
                      <tr className="sas-table__row" key={i}>
                        <td className="sas-table__td">
                          {v.name}
                          {v.description && <span className="flow-sp-var-desc">{v.description}</span>}
                        </td>
                        <td className="sas-table__td">{v.role ?? ''}</td>
                        <td className="sas-table__td">{v.type ?? ''}</td>
                        <td className="sas-table__td">{displayLength(v.length, v.type)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {modelDetail.properties && modelDetail.properties.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Properties</h5>
                <table className="sas-table sas-table--compact">
                  <thead className="sas-table__head">
                    <tr>
                      <th className="sas-table__th">Name</th>
                      <th className="sas-table__th">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modelDetail.properties.map((p, i) => (
                      <tr className="sas-table__row" key={i}>
                        <td className="sas-table__td">{p.name}</td>
                        <td className="sas-table__td">{p.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </CollapsibleSection>
        )}

        {/* Treatment Group */}
        {treatmentGroup && (
          <CollapsibleSection title="Treatment Group">
            {(() => {
              const link = step?.customObject
                ? buildCustomObjectDeepLink(step.customObject.type, step.customObject.uri)
                : null;
              return link ? <FlowDeepLink url={link.url} label={link.label} /> : null;
            })()}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Name:</span>
              <span className="flow-sp-detail__value">{treatmentGroup.name}</span>
            </div>
            {treatmentGroup.description && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Description:</span>
                <span className="flow-sp-detail__value">{treatmentGroup.description}</span>
              </div>
            )}
            {treatmentGroup.majorRevision !== undefined && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Version:</span>
                <span className="flow-sp-detail__value">{treatmentGroup.majorRevision}.{treatmentGroup.minorRevision ?? 0}</span>
              </div>
            )}
            {treatmentGroup.activationStatus && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Activation:</span>
                <span className={`flow-sp-badge flow-sp-badge--${treatmentGroup.activationStatus === 'active' ? 'active' : 'inactive'}`}>
                  {treatmentGroup.activationStatus}
                </span>
              </div>
            )}
            {treatmentDefs.length > 0 && (
              <>
                <h5 className="flow-side-panel__section-title">Treatment Definitions ({treatmentDefs.length})</h5>
                {treatmentDefs.map((def) => (
                  <div key={def.id} className="flow-sp-card">
                    <div className="flow-sp-card__title">{def.name}</div>
                    {def.description && (
                      <div className="flow-sp-detail">
                        <span className="flow-sp-detail__label">Description:</span>
                        <span className="flow-sp-detail__value">{def.description}</span>
                      </div>
                    )}
                    {def.status && (
                      <div className="flow-sp-detail">
                        <span className="flow-sp-detail__label">Status:</span>
                        <span className="flow-sp-detail__value">{def.status}</span>
                      </div>
                    )}
                    {def.attributes && def.attributes.length > 0 && (
                      <>
                        <h6 className="flow-side-panel__section-title">Attributes</h6>
                        <table className="sas-table sas-table--compact">
                          <thead className="sas-table__head">
                            <tr>
                              <th className="sas-table__th">Name</th>
                              <th className="sas-table__th">Default</th>
                              <th className="sas-table__th">Type</th>
                            </tr>
                          </thead>
                          <tbody>
                            {def.attributes.map((attr, ai) => (
                              <tr className="sas-table__row" key={ai}>
                                <td className="sas-table__td">{attr.name}</td>
                                <td className="sas-table__td">{attr.defaultValue !== undefined ? String(attr.defaultValue) : '—'}</td>
                                <td className="sas-table__td">{attr.valueConstraints?.dataType ?? ''}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </>
                    )}
                    {def.eligibility && (
                      <div className="flow-sp-detail">
                        <span className="flow-sp-detail__label">Eligibility Rule Set:</span>
                        <span className="flow-sp-detail__value">
                          {treatmentEligibilityRuleSets.get(def.id)?.name ?? def.eligibility.ruleSetName ?? def.eligibility.ruleSetUri ?? '—'}
                        </span>
                      </div>
                    )}
                    {def.eligibility?.startDate && (
                      <div className="flow-sp-detail">
                        <span className="flow-sp-detail__label">Start Date:</span>
                        <span className="flow-sp-detail__value">{def.eligibility.startDate}</span>
                      </div>
                    )}
                    {def.eligibility?.endDate && (
                      <div className="flow-sp-detail">
                        <span className="flow-sp-detail__label">End Date:</span>
                        <span className="flow-sp-detail__value">{def.eligibility.endDate}</span>
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
          </CollapsibleSection>
        )}

        {/* Decision Node Type */}
        {nodeTypeDetail && (
          <CollapsibleSection title="Decision Node Type">
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Name:</span>
              <span className="flow-sp-detail__value">{nodeTypeDetail.name}</span>
            </div>
            {nodeTypeDetail.description && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Description:</span>
                <span className="flow-sp-detail__value">{nodeTypeDetail.description}</span>
              </div>
            )}
            {nodeTypeDetail.type && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Type:</span>
                <span className="flow-sp-detail__value">{nodeTypeDetail.type}</span>
              </div>
            )}
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Has Inputs:</span>
              <span className="flow-sp-detail__value">{nodeTypeDetail.hasInputs ? 'Yes' : 'No'}</span>
            </div>
            <div className="flow-sp-detail">
              <span className="flow-sp-detail__label">Has Outputs:</span>
              <span className="flow-sp-detail__value">{nodeTypeDetail.hasOutputs ? 'Yes' : 'No'}</span>
            </div>
            {nodeTypeDetail.hasProperties && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Has Properties:</span>
                <span className="flow-sp-detail__value">Yes</span>
              </div>
            )}
          </CollapsibleSection>
        )}

        {/* API Links (merged into asset descriptions) */}
        {step?.links && step.links.length > 0 && (
          <div className="flow-sp-links-list">
            {step.links.map((link, i) => {
              const uri = link.uri || link.href;
              const deepLink = uri ? buildDeepLinkFromUri(uri) : null;
              return (
                <div key={i} className="flow-sp-link-item">
                  {deepLink && <FlowDeepLink url={deepLink.url} label={deepLink.label} />}
                  {uri && (
                    <a
                      href={uri}
                      className="flow-sp-link-uri"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        e.preventDefault();
                        window.open(uri.startsWith('http') ? uri : `${getSasViyaUrl()}${uri}`, '_blank');
                      }}
                    >
                      {uri}
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* ---- Mappings ---- */}
        {step?.mappings && step.mappings.length > 0 && (
          <CollapsibleSection title="Mappings">
            {step.mappingDataGridName && (
              <div className="flow-sp-detail">
                <span className="flow-sp-detail__label">Data Grid:</span>
                <span className="flow-sp-detail__value">{step.mappingDataGridName}</span>
              </div>
            )}
            <table className="sas-table sas-table--compact">
              <thead className="sas-table__head">
                <tr>
                  <th className="sas-table__th">Decision Term</th>
                  <th className="sas-table__th">Direction</th>
                  <th className="sas-table__th">Step Term</th>
                </tr>
              </thead>
              <tbody>
                {step.mappings.map((m: StepMapping, i: number) => (
                  <tr className="sas-table__row" key={m.id ?? i}>
                    <td className="sas-table__td">{varName(m.targetDecisionTermName)}</td>
                    <td className="sas-table__td">
                      <span className={directionBadgeClass(m.direction)}>
                        {directionLabel(m.direction)}
                      </span>
                    </td>
                    <td className="sas-table__td">{m.stepTermName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CollapsibleSection>
        )}

        {/* ---- Variable Assignments ---- */}
        {step?.assignments && step.assignments.length > 0 && (
          <CollapsibleSection title="Variable Assignments">
            <table className="sas-table sas-table--compact">
              <thead className="sas-table__head">
                <tr>
                  <th className="sas-table__th">Variable</th>
                  <th className="sas-table__th">Value</th>
                  <th className="sas-table__th">Type</th>
                </tr>
              </thead>
              <tbody>
                {step.assignments.map((a: VariableAssignment) => (
                  <tr className="sas-table__row" key={a.id}>
                    <td className="sas-table__td">{varName(a.variableName)}</td>
                    <td className="sas-table__td flow-sp-code">{a.value ?? ''}</td>
                    <td className="sas-table__td">{a.dataType ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CollapsibleSection>
        )}

        {/* ---- Raw JSON ---- */}
        {step && (
          <CollapsibleSection title="Raw JSON" defaultOpen={false}>
            <RawStepJson step={step} />
          </CollapsibleSection>
        )}
      </div>
    </div>
  );
}
