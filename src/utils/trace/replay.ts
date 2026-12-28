// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Replay one record's trace rows on the flow graph the diagram draws.
 *
 * The walk starts at Start and follows edges. It consumes rows in order and
 * never decides a branch itself: at a branching step it takes the case the
 * branch row names, and when there is no branch row it stops and says so
 * (tracing at level 1 writes none). One case is read from what is missing:
 * the generator leaves one arm of a branch without a marker, and a marked
 * arm writes its row before anything else, so a branch whose next row is not
 * its own took the arm without a marker. Nothing here evaluates a condition
 * or runs decision logic; the rows are what the runtime wrote.
 *
 * Rows written by the trace markers:
 * - decision: at the start of the decision, and of a traced sub-decision;
 * - ruleset: first row of a traced rule set, with its ID and revision;
 * - rule: one per rule that fired, after its rule set row, by rule name;
 * - branch: first row of an arm, id = the branching step's ID,
 *   ref = Yes / No (condition), a case ID or "default" (branch), or a case
 *   ID (A/B test);
 * - value: after the node that changed the variable;
 * - point: written by a DS2 code file.
 *
 * Trace marker nodes (assignments to the trace variables, and the shared
 * rule set that appends a row) are part of the path but flagged, so the
 * diagram can hide them.
 */

import type { Edge, Node } from '@xyflow/react';
import type { SidNodeData, SidNodeType, Step } from '../../types/sid';
import { abTestCaseLabel } from '../../flow/sidToReactFlow';
import { isTraceHelperName, isTraceVariableName, type TraceRow } from './contract';

export interface ReplayRuleSet {
  /** The rule set step's rule set ID. */
  id: string;
  /** The revision the rule set row named, or null when the rule set wrote no row. */
  ver: string | null;
  /** The rule set row, or null when the rule set wrote none (not traced, or traced below level 1). */
  row: TraceRow | null;
  /** Rule rows after the rule set row, in firing order. */
  rules: TraceRow[];
  /** The version the decision pins for this rule set step, when it names one. */
  pinned: string | null;
}

/**
 * A node's name in a path, the player and coverage. A multi-way branch case
 * is drawn with its condition; here it is named as its author named the arm
 * ("690 and above"), when it has a label.
 */
export function traceNodeLabel(data: SidNodeData): string {
  return data.branchStepId && data.step?.name ? data.step.name : data.label;
}

export interface ReplayStep {
  nodeId: string;
  /** The SID step behind the node, when there is one. */
  stepId: string | null;
  nodeType: SidNodeType;
  label: string;
  /** A trace marker node: an assignment to the trace variables, or the shared rule set that appends a row. */
  marker: boolean;
  /** The edge the walk left the node by; null at End or where the walk stopped. */
  edgeId: string | null;
  /**
   * At a branching node: the branch row that chose the edge. For the arm
   * without a marker, which writes no row, the row is made up from the arm
   * (index -1) and `inferred` is set.
   */
  branch: { row: TraceRow; edgeLabel: string; inferred?: boolean } | null;
  ruleset: ReplayRuleSet | null;
  /** A sub-decision or decision row consumed at this node. */
  decisionRow: TraceRow | null;
  /** Value rows written after this node. */
  values: TraceRow[];
  /** Point rows a code file wrote at this node. */
  points: TraceRow[];
}

export type ReplayStop =
  /** A branching node with no branch row for it: the trace has no branch rows (level 1), or this branch has no marker. */
  | { kind: 'unmarkedBranch'; nodeId: string; label: string }
  /** The branch row names a case this branch does not have. */
  | { kind: 'unknownCase'; nodeId: string; ref: string }
  /** A parallel process: its branches run in an order the trace does not pin down. */
  | { kind: 'parallel'; nodeId: string }
  /** The node has no way out the walk can follow. */
  | { kind: 'noEdge'; nodeId: string }
  /** The walk visited more nodes than the graph can hold without a loop. */
  | { kind: 'loop'; nodeId: string }
  /** End was reached with rows not consumed. */
  | { kind: 'leftoverRows'; firstIndex: number; count: number };

export interface ReplayResult {
  /** complete: End reached and every row consumed. stopped: see `stop`. */
  status: 'complete' | 'stopped';
  steps: ReplayStep[];
  stop: ReplayStop | null;
  /** The decision row at the top of the trace. */
  decision: { id: string; ver: string | null } | null;
  /** Rows consumed, out of all rows. */
  consumed: number;
  total: number;
}

export interface FlowGraph {
  nodes: Node<SidNodeData>[];
  edges: Edge[];
}

const sameId = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** An assignment node that only assigns trace variables. */
export function isMarkerAssignment(step: Step | undefined): boolean {
  const list = step?.assignments;
  return !!list && list.length > 0 && list.every((a) => isTraceVariableName(a.variableName));
}

/**
 * A rule set step that feeds the trace helpers in: the shared rule set that
 * appends a row. A traced rule set maps decisionTraceRow out as well, which
 * does not make it a marker.
 */
export function isMarkerRuleSet(step: Step | undefined): boolean {
  return (
    !!step?.ruleset &&
    !!step.mappings?.some((m) => isTraceHelperName(m.stepTermName) && m.stepTermName.toLowerCase() !== 'decisiontracerow')
  );
}

/** True for a node the trace markers added. */
export function isMarkerNode(data: SidNodeData): boolean {
  if (data.nodeType === 'assignment') return isMarkerAssignment(data.step);
  if (data.nodeType === 'ruleset') return isMarkerRuleSet(data.step);
  return false;
}

/**
 * The branch row an arm's marker writes: the constants of the marker
 * assignment that starts the arm. SAS Intelligent Decisioning gives a new
 * revision (locking one for publishing makes one) new step and case IDs,
 * but copies these constants, so they still name the arm the row was
 * written in.
 */
export function branchMarkerOf(step: Step | undefined): { id: string; ref: string } | null {
  if (!isMarkerAssignment(step)) return null;
  const value = (name: string) => step!.assignments!.find((a) => a.variableName.toLowerCase() === name.toLowerCase())?.value ?? null;
  if ((value('decisionTraceKind') ?? '').trim().toLowerCase() !== 'branch') return null;
  const id = value('decisionTraceId');
  return id ? { id, ref: value('decisionTraceRef') ?? '' } : null;
}

const rowWritesMarker = (row: TraceRow, marker: { id: string; ref: string } | null): boolean =>
  !!marker && sameId(row.id, marker.id) && (row.ref ?? '').trim().toLowerCase() === marker.ref.trim().toLowerCase();

type BranchArm = { edge: Edge; ref: string; caseNode: string };

/** What every replay on the same graph looks up. */
interface GraphIndex {
  byId: ReadonlyMap<string, Node<SidNodeData>>;
  /** The edges leaving each node. */
  out: ReadonlyMap<string, Edge[]>;
  start: Node<SidNodeData> | undefined;
  /** Per branch (or branching node), filled as records reach it: see `unmarkedArm`. */
  unmarkedArms: Map<string, { arm: BranchArm | null; ids: Set<string> }>;
}

// Kept per graph object, since a batch replays thousands of records on one
// graph. A graph must therefore not be changed in place once it was replayed on.
const graphIndexes = new WeakMap<FlowGraph, GraphIndex>();

function graphIndexOf(graph: FlowGraph): GraphIndex {
  const known = graphIndexes.get(graph);
  if (known) return known;
  const out = new Map<string, Edge[]>();
  for (const e of graph.edges) {
    const list = out.get(e.source);
    if (list) list.push(e);
    else out.set(e.source, [e]);
  }
  const index: GraphIndex = {
    byId: new Map(graph.nodes.map((n) => [n.id, n])),
    out,
    start: graph.nodes.find((n) => n.data.nodeType === 'start'),
    unmarkedArms: new Map(),
  };
  graphIndexes.set(graph, index);
  return index;
}

export function replayTrace(graph: FlowGraph, rows: readonly TraceRow[]): ReplayResult {
  const { byId, out, start, unmarkedArms } = graphIndexOf(graph);

  let cursor = 0;
  const peek = (): TraceRow | undefined => rows[cursor];

  const startsWithMarker = (nodeId: string, row: TraceRow): boolean => rowWritesMarker(row, branchMarkerOf(byId.get(nodeId)?.data.step));
  /**
   * The way out of a branching node chosen by the marker that starts an arm.
   * A case node passes a row for a later case (or the default) on through
   * its No edge without using it up.
   */
  const chooseByMarker = (nodeId: string, row: TraceRow): { edge: Edge; consume: boolean } | null => {
    const edges = out.get(nodeId) ?? [];
    const direct = edges.find((e) => startsWithMarker(e.target, row));
    if (direct) return { edge: direct, consume: true };
    const data = byId.get(nodeId)?.data;
    if (!data?.branchStepId || !data.caseId) return null;
    const no = edges.find((e) => e.label === 'No');
    // Follow the chain of case nodes of the same branch to see whether a later arm has the marker.
    for (let next = no?.target, hops = 0; next && hops < 1000; hops++) {
      const n = byId.get(next);
      if (!n) break;
      if (n.data.branchStepId !== data.branchStepId || !n.data.caseId) return startsWithMarker(next, row) && no ? { edge: no, consume: false } : null;
      const ways = out.get(next) ?? [];
      if (ways.some((e) => startsWithMarker(e.target, row))) return no ? { edge: no, consume: false } : null;
      next = ways.find((e) => e.label === 'No')?.target;
    }
    return null;
  };
  /**
   * The arms of a branch: for a branch's chain of case nodes each case's Yes
   * target and the default (the last No target); otherwise every way out.
   */
  const armsOf = (node: Node<SidNodeData>): BranchArm[] => {
    const d = node.data;
    if (d.branchStepId && d.caseId) {
      const chain = graph.nodes.filter((n) => n.data.branchStepId === d.branchStepId && n.data.caseId);
      const inChain = new Set(chain.map((n) => n.id));
      const arms: BranchArm[] = [];
      for (const c of chain) {
        for (const e of out.get(c.id) ?? []) {
          if (e.label === 'Yes') arms.push({ edge: e, ref: c.data.caseId!, caseNode: c.id });
          else if (e.label === 'No' && !inChain.has(e.target)) arms.push({ edge: e, ref: 'default', caseNode: c.id });
        }
      }
      return arms;
    }
    return (out.get(node.id) ?? []).map((e) => {
      const tc = d.nodeType === 'abtest' ? d.step?.abTestCases?.find((c) => abTestCaseLabel(c) === e.label) : undefined;
      return { edge: e, ref: tc?.id ?? String(e.label ?? ''), caseNode: node.id };
    });
  };
  /** The one arm of a branch without a marker, when all the others have one, and the IDs its markers write. */
  const unmarkedArm = (node: Node<SidNodeData>, branchId: string | undefined) => {
    const key = node.data.branchStepId ?? node.id;
    let known = unmarkedArms.get(key);
    if (!known) {
      const arms = armsOf(node);
      const markers = arms.map((a) => branchMarkerOf(byId.get(a.edge.target)?.data.step));
      const bare = arms.filter((_, i) => !markers[i]);
      const ids = new Set(markers.flatMap((m) => (m ? [m.id.toLowerCase()] : [])));
      if (branchId) ids.add(branchId.toLowerCase());
      known = { arm: arms.length > 1 && bare.length === 1 ? bare[0] : null, ids };
      unmarkedArms.set(key, known);
    }
    return known;
  };

  const steps: ReplayStep[] = [];
  let decision: ReplayResult['decision'] = null;

  const result = (stop: ReplayStop | null): ReplayResult => ({
    status: stop ? 'stopped' : 'complete',
    steps,
    stop,
    decision,
    consumed: cursor,
    total: rows.length,
  });

  if (peek()?.kind === 'decision') {
    const r = rows[cursor++];
    decision = { id: r.id, ver: r.ver };
  }

  if (!start) return result({ kind: 'noEdge', nodeId: '' });

  // A flow without loops visits each node at most once per record; allow
  // generous slack for cross-branch links before calling it a loop.
  const limit = graph.nodes.length * 4 + 16;
  let node: Node<SidNodeData> | undefined = start;

  for (let visits = 0; node; visits++) {
    if (visits > limit) return result({ kind: 'loop', nodeId: node.id });
    const data: SidNodeData = node.data;
    const step: ReplayStep = {
      nodeId: node.id,
      stepId: data.step?.id ?? null,
      nodeType: data.nodeType,
      label: traceNodeLabel(data),
      marker: isMarkerNode(data),
      edgeId: null,
      branch: null,
      ruleset: null,
      decisionRow: null,
      values: [],
      points: [],
    };
    steps.push(step);

    if (data.nodeType === 'end') break;

    // A traced sub-decision writes its own decision row on entry.
    if (data.nodeType === 'decision' && data.subDecisionExpanded && peek()?.kind === 'decision') {
      step.decisionRow = rows[cursor++];
    }

    // A rule set writes its row first, then one row per rule that fired.
    if (data.nodeType === 'ruleset' && !step.marker && data.step?.ruleset) {
      const rsId = data.step.ruleset.id;
      const pinned = data.step.ruleset.versionId ?? null;
      const head = peek();
      if (head?.kind === 'ruleset' && sameId(head.id, rsId)) {
        cursor++;
        const rules: TraceRow[] = [];
        while (peek()?.kind === 'rule') rules.push(rows[cursor++]);
        step.ruleset = { id: rsId, ver: head.ver, row: head, rules, pinned };
      } else {
        step.ruleset = { id: rsId, ver: null, row: null, rules: [], pinned };
      }
    }

    if (data.nodeType === 'code_file') {
      while (peek()?.kind === 'point') step.points.push(rows[cursor++]);
    }
    // Value rows belong to the step that wrote the variable, never to a marker on the way to it.
    if (!step.marker) while (peek()?.kind === 'value') step.values.push(rows[cursor++]);

    const edges = out.get(node.id) ?? [];
    let chosen: Edge | undefined;

    if (data.nodeType === 'parallel' && edges.length > 1) {
      return result({ kind: 'parallel', nodeId: node.id });
    }

    const isCase = !!data.branchStepId && !!data.caseId;
    const isBinary = (data.nodeType === 'condition' || data.nodeType === 'cond_expr') && !isCase;
    const isAbTest = data.nodeType === 'abtest';

    if (isCase || isBinary || isAbTest) {
      const branchId = isCase ? data.branchStepId! : data.step?.id;
      const head = peek();
      const marked = head?.kind === 'branch' ? chooseByMarker(node.id, head) : null;
      const lone = unmarkedArm(node, branchId);
      const ownRow = head?.kind === 'branch' && lone.ids.has(head.id.toLowerCase());
      if (!marked && !ownRow && lone.arm) {
        // No row of this branch comes next: it took the arm without a marker.
        const arm = lone.arm;
        if (!isCase || arm.caseNode === node.id) {
          chosen = arm.edge;
          step.branch = {
            row: { index: -1, kind: 'branch', id: branchId ?? '', ref: arm.ref, ver: null, num: null, chr: null, reason: null },
            edgeLabel: String(arm.edge.label ?? ''),
            inferred: true,
          };
        } else {
          // A case node before the one whose arm it is: pass on down the chain.
          chosen = edges.find((e) => e.label === 'No');
        }
      } else if (marked && head) {
        chosen = marked.edge;
        if (marked.consume) {
          cursor++;
          step.branch = { row: head, edgeLabel: String(marked.edge.label ?? '') };
        }
      } else {
        if (!head || head.kind !== 'branch' || !sameId(head.id, branchId)) {
          return result({ kind: 'unmarkedBranch', nodeId: node.id, label: step.label });
        }
        const ref = head.ref ?? '';
        let label: string | null = null;

        if (isBinary) {
          if (/^yes$/i.test(ref)) label = 'Yes';
          else if (/^no$/i.test(ref)) label = 'No';
          if (label) cursor++;
        } else if (isCase) {
          const caseIds = data.caseIds ?? [];
          const last = caseIds[caseIds.length - 1] === data.caseId;
          if (sameId(ref, data.caseId)) {
            label = 'Yes';
            cursor++;
          } else if (/^default$/i.test(ref) || caseIds.some((c) => sameId(c, ref))) {
            // Not this case: pass on to the next case, or to the default arm.
            label = 'No';
            if (last && /^default$/i.test(ref)) cursor++;
            else if (last) return result({ kind: 'unknownCase', nodeId: node.id, ref });
          }
        } else {
          const tc = data.step?.abTestCases?.find((c) => sameId(c.id, ref));
          if (tc) {
            label = abTestCaseLabel(tc);
            cursor++;
          }
        }

        if (!label) return result({ kind: 'unknownCase', nodeId: node.id, ref });
        chosen = edges.find((e) => e.label === label);
        // Only rows that decided a branch are recorded on the step; a case node
        // passed over keeps the row for the case that matches.
        if (chosen && rows[cursor - 1] === head) step.branch = { row: head, edgeLabel: label };
      }
    } else if (edges.length === 1) {
      chosen = edges[0];
    } else if (edges.length > 1) {
      // Several unlabelled ways out: nothing in the trace picks one.
      return result({ kind: 'noEdge', nodeId: node.id });
    }

    if (!chosen) return result({ kind: 'noEdge', nodeId: node.id });
    step.edgeId = chosen.id;
    node = byId.get(chosen.target);
  }

  if (cursor < rows.length) {
    return result({ kind: 'leftoverRows', firstIndex: rows[cursor].index, count: rows.length - cursor });
  }
  return result(null);
}

/**
 * Without branch rows the trace still says which rule sets wrote rows and
 * which rules fired, in order. This lists them, each with the diagram nodes
 * that use that rule set (one node pins it down; several are ambiguous).
 */
export interface RuleSetVisit {
  row: TraceRow;
  rules: TraceRow[];
  values: TraceRow[];
  nodeIds: string[];
}

export function ruleSetSequence(graph: FlowGraph, rows: readonly TraceRow[]): RuleSetVisit[] {
  const visits: RuleSetVisit[] = [];
  for (const row of rows) {
    if (row.kind === 'ruleset') {
      const nodeIds = graph.nodes
        .filter((n) => n.data.nodeType === 'ruleset' && !isMarkerRuleSet(n.data.step) && sameId(n.data.step?.ruleset?.id, row.id))
        .map((n) => n.id);
      visits.push({ row, rules: [], values: [], nodeIds });
    } else if (row.kind === 'rule' && visits.length > 0) {
      visits[visits.length - 1].rules.push(row);
    } else if (row.kind === 'value' && visits.length > 0) {
      visits[visits.length - 1].values.push(row);
    }
  }
  return visits;
}
