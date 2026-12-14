// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The Sankey views of a traced batch. Each view turns the records' visits
 * into columns of nodes and the links between them; every node and link
 * keeps the records behind it, so any count opens its records. Like the
 * rest of the trace, the views count what the trace rows say happened.
 */

import type { BusinessRule } from '../../api/rulesets';
import type { SidNodeType } from '../../types/sid';
import type { RecordVisit, TraceAggregate } from './aggregate';
import { deciderOf, firingLabel, type RuleLookup } from './decider';
import type { FlowGraph } from './replay';

export type SankeyTone = 'start' | 'ruleset' | 'rule' | 'none' | 'outcome' | 'reason' | 'value' | 'node';

export interface SankeyNode {
  id: string;
  label: string;
  column: number;
  tone: SankeyTone;
  /** The flow node type, for the colour of a flow node. */
  nodeType: SidNodeType | null;
  /** The flow nodes it stands for (several when a straight stretch is collapsed). */
  flowNodeIds: string[];
  records: number[];
}

export interface SankeyLink {
  id: string;
  source: string;
  target: string;
  records: number[];
}

export interface SankeyModel {
  /** A title per column, or null when the columns have none (after collapsing). */
  columns: Array<string | null>;
  nodes: SankeyNode[];
  links: SankeyLink[];
  /** Records drawn. */
  total: number;
  /** What the view leaves out, in words; empty when nothing. */
  notes: string[];
}

/** Collects nodes and links as records pass through them. */
class Builder {
  readonly nodes = new Map<string, SankeyNode>();
  readonly links = new Map<string, SankeyLink>();
  private readonly drawn = new Set<number>();

  node(id: string, label: string, column: number, tone: SankeyTone, flowNodeId: string | null = null, nodeType: SidNodeType | null = null): string {
    if (!this.nodes.has(id)) {
      this.nodes.set(id, { id, label, column, tone, nodeType, flowNodeIds: flowNodeId ? [flowNodeId] : [], records: [] });
    }
    return id;
  }

  /** One record through a sequence of nodes. */
  pass(record: number, ids: string[]): void {
    this.drawn.add(record);
    ids.forEach((id, i) => {
      this.nodes.get(id)!.records.push(record);
      if (i === 0) return;
      const lid = `${ids[i - 1]}→${id}`;
      let link = this.links.get(lid);
      if (!link) this.links.set(lid, (link = { id: lid, source: ids[i - 1], target: id, records: [] }));
      link.records.push(record);
    });
  }

  build(columns: Array<string | null>, notes: string[]): SankeyModel {
    return { columns, nodes: [...this.nodes.values()], links: [...this.links.values()], total: this.drawn.size, notes };
  }
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** The traced records, as positions. */
const tracedRecords = (agg: TraceAggregate): number[] => agg.visitsOf.flatMap((v, i) => (v ? [i] : []));

/** The traced rule set visits of a record, in order. */
const ruleSetVisits = (visits: readonly RecordVisit[]): RecordVisit[] => visits.filter((v) => v.ruleSetId && v.ruleSetTraced);

/** The value an outcome is counted by, for a record. */
export type OutcomeOf = (record: number) => string;

/**
 * Rule set flow: the rule sets each record reached, in order, ending in
 * its value of the chosen output.
 */
export function ruleSetFlow(agg: TraceAggregate, outcomeName: string, outcomeOf: OutcomeOf): SankeyModel {
  const b = new Builder();
  const records = tracedRecords(agg);
  const seqs = records.map((i) => ruleSetVisits(agg.visitsOf[i]!));
  const depth = Math.max(0, ...seqs.map((s) => s.length));
  const start = b.node('start', 'Traced records', 0, 'start');
  records.forEach((i, k) => {
    const ids = [start, ...seqs[k].map((v, c) => b.node(`rs${c + 1}:${v.nodeId}`, v.label, c + 1, 'ruleset', v.nodeId, v.nodeType))];
    ids.push(b.node(`out:${outcomeOf(i)}`, outcomeOf(i), depth + 1, 'outcome'));
    b.pass(i, ids);
  });
  const columns = ['Start', ...Array.from({ length: depth }, (_, c) => `Rule set ${c + 1}`), outcomeName];
  const none = seqs.filter((s) => s.length === 0).length;
  return b.build(columns, none > 0 ? [`${plural(none, 'record')} reached no traced rule set.`] : []);
}

/**
 * Reasons: the rule set flow with one more column that splits each outcome
 * by the rule that decided it (its reason, or its name).
 */
export function reasonsFlow(agg: TraceAggregate, outcomeName: string, outcomeOf: OutcomeOf, lookup: RuleLookup): SankeyModel {
  const base = ruleSetFlow(agg, outcomeName, outcomeOf);
  const b = new Builder();
  for (const n of base.nodes) b.node(n.id, n.label, n.column, n.tone, n.flowNodeIds[0] ?? null, n.nodeType);
  const outColumn = base.columns.length - 1;
  let unknown = 0;
  for (const i of tracedRecords(agg)) {
    const visits = agg.visitsOf[i]!;
    const seq = ruleSetVisits(visits);
    const ids = ['start', ...seq.map((v, c) => `rs${c + 1}:${v.nodeId}`), `out:${outcomeOf(i)}`];
    const decider = deciderOf(visits, outcomeName, lookup);
    if (!decider) unknown++;
    const label = decider ? firingLabel(decider) : 'Deciding rule not known';
    ids.push(b.node(`why:${outcomeOf(i)}|${label}`, label, outColumn + 1, decider ? 'reason' : 'none', decider?.nodeId ?? null));
    b.pass(i, ids);
  }
  const notes = [...base.notes];
  if (unknown > 0) {
    notes.push(
      `For ${plural(unknown, 'record')}, no fired rule is known to set ${outcomeName}: a code file, a model, a complex action or an untraced rule set may have set it.`,
    );
  }
  return b.build([...base.columns, 'Decided by'], notes);
}

/**
 * Inside a rule set: one column per IF chain, holding the rule that fired
 * in that chain or "No rule fired". A chain starts at each IF rule; ELSEIF,
 * ELSE and OR rules continue it.
 */
export function insideRuleSet(
  agg: TraceAggregate,
  ruleSetId: string,
  label: string,
  rules: readonly BusinessRule[] | null,
): SankeyModel {
  const b = new Builder();
  const chainOf = new Map<string, number>();
  const chainTitles: string[] = [];
  (rules ?? []).forEach((r) => {
    const c = (r.conditional ?? '').toLowerCase();
    if (chainTitles.length === 0 || !['elseif', 'else', 'or'].includes(c)) chainTitles.push(`Chain ${chainTitles.length + 1}: ${r.name}`);
    chainOf.set(r.name.toLowerCase(), chainTitles.length);
  });
  const chains = Math.max(1, chainTitles.length);
  const start = b.node('start', label, 0, 'start');
  let repeated = 0;
  let unknownRules = 0;
  for (const i of tracedRecords(agg)) {
    const visits = agg.visitsOf[i]!.filter((v) => v.ruleSetId?.toLowerCase() === ruleSetId.toLowerCase() && v.ruleSetTraced);
    if (visits.length === 0) continue;
    if (visits.length > 1) repeated++;
    const fired = visits[0].rules;
    const ids = [start];
    if (!rules) {
      const names = fired.map((r) => r.id);
      ids.push(b.node(`c1:${names.join('+').toLowerCase()}`, names.length ? names.join(' + ') : 'No rule fired', 1, names.length ? 'rule' : 'none'));
    } else {
      const outside = fired.filter((r) => !chainOf.has(r.id.toLowerCase()));
      if (outside.length > 0) unknownRules++;
      for (let c = 1; c <= chains; c++) {
        const names = fired.filter((r) => chainOf.get(r.id.toLowerCase()) === c).map((r) => r.id);
        ids.push(
          names.length > 0
            ? b.node(`c${c}:${names.join('+').toLowerCase()}`, names.join(' + '), c, 'rule')
            : b.node(`c${c}:-`, 'No rule fired', c, 'none'),
        );
      }
      if (outside.length > 0) ids.push(b.node(`x:${outside.map((r) => r.id).join('+').toLowerCase()}`, outside.map((r) => r.id).join(' + '), chains + 1, 'none'));
    }
    b.pass(i, ids);
  }
  const notes: string[] = [];
  if (!rules) notes.push('The rules of this rule set could not be read, so the rules are not split into IF chains.');
  if (repeated > 0) notes.push(`${plural(repeated, 'record')} passed this rule set more than once; the first pass is shown.`);
  if (unknownRules > 0) notes.push(`${plural(unknownRules, 'record')} fired rules this version of the rule set does not have; they are in the last column.`);
  const columns = rules ? ['Reached', ...chainTitles, ...(unknownRules > 0 ? ['Not in this version'] : [])] : ['Reached', 'Rules fired'];
  return b.build(columns, notes);
}

/** Each node's rank in the flow: the longest run of edges from a node with no way in. */
export function graphRanks(graph: FlowGraph): Map<string, number> {
  const incoming = new Map<string, string[]>();
  for (const n of graph.nodes) incoming.set(n.id, []);
  for (const e of graph.edges) incoming.get(e.target)?.push(e.source);
  const rank = new Map<string, number>();
  const visiting = new Set<string>();
  const rankOf = (id: string): number => {
    const known = rank.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // a loop: break it here
    visiting.add(id);
    const r = Math.max(-1, ...(incoming.get(id) ?? []).map(rankOf)) + 1;
    visiting.delete(id);
    rank.set(id, r);
    return r;
  };
  for (const n of graph.nodes) rankOf(n.id);
  return rank;
}

/** Decision paths: every flow node the records passed, by rank, Start to End. */
export function decisionPaths(agg: TraceAggregate, graph: FlowGraph): SankeyModel {
  const b = new Builder();
  const ranks = graphRanks(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const used = new Set<number>();
  for (const i of tracedRecords(agg)) {
    const ids = agg.visitsOf[i]!.map((v) => {
      const r = ranks.get(v.nodeId) ?? 0;
      used.add(r);
      return b.node(`n:${v.nodeId}`, v.label, r, v.nodeType === 'start' || v.nodeType === 'end' ? 'start' : 'node', v.nodeId, byId.get(v.nodeId)?.data.nodeType ?? v.nodeType);
    });
    b.pass(i, ids);
  }
  // Ranks no record reached leave no gap.
  const order = [...used].sort((a, c) => a - c);
  const columnOf = new Map(order.map((r, c) => [r, c]));
  const model = b.build(order.map(() => null), []);
  for (const n of model.nodes) n.column = columnOf.get(n.column) ?? 0;
  const stopped = agg.paths.filter((p) => p.status === 'stopped').reduce((s, p) => s + p.records.length, 0);
  if (stopped > 0) model.notes.push(`${plural(stopped, 'record')} have paths that stop where the trace does not say how they go on.`);
  return model;
}

/** A value as the journey counts it: numbers by band, text as it is, missing as "missing". */
interface Bander {
  band: (num: number | null, chr: string | null) => string;
}

const MAX_TEXT_VALUES = 8;
const NUMBER_BANDS = 5;

function bander(values: Array<{ num: number | null; chr: string | null }>): Bander {
  const nums = values.map((v) => v.num).filter((n): n is number => n !== null && Number.isFinite(n)).sort((a, c) => a - c);
  const texts = new Map<string, number>();
  for (const v of values) if (v.num === null && v.chr !== null) texts.set(v.chr, (texts.get(v.chr) ?? 0) + 1);
  const keep = new Set([...texts.entries()].sort((a, c) => c[1] - a[1]).slice(0, MAX_TEXT_VALUES).map(([t]) => t));
  // Band edges at quantiles; equal edges merge, so few distinct values give few bands.
  const distinct = [...new Set(nums)];
  let edges: number[] = [];
  if (distinct.length > NUMBER_BANDS) {
    for (let k = 1; k < NUMBER_BANDS; k++) edges.push(nums[Math.floor((k * nums.length) / NUMBER_BANDS)]);
    edges = [...new Set(edges)];
  }
  const fmt = (n: number) => (Math.abs(n) >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(Math.round(n * 100) / 100));
  return {
    band(num, chr) {
      if (num !== null && Number.isFinite(num)) {
        if (distinct.length <= NUMBER_BANDS) return fmt(num);
        const k = edges.findIndex((e) => num < e);
        const lo = k <= 0 ? (k === 0 ? nums[0] : edges[edges.length - 1]) : edges[k - 1];
        const hi = k === -1 ? nums[nums.length - 1] : edges[k];
        return k === -1 ? `${fmt(lo)} – ${fmt(hi)}` : `${fmt(lo)} to under ${fmt(hi)}`;
      }
      if (chr !== null) return keep.has(chr) ? `'${chr}'` : 'Other text';
      return 'missing';
    },
  };
}

/** The watched variables of a batch: the names on its value rows, most records first. */
export function watchedVariables(agg: TraceAggregate): string[] {
  const count = new Map<string, { name: string; n: number }>();
  for (const visits of agg.visitsOf) {
    const seen = new Set<string>();
    for (const v of visits ?? []) for (const row of v.values) seen.add(row.id);
    for (const name of seen) {
      const k = name.toLowerCase();
      const c = count.get(k);
      if (c) c.n++;
      else count.set(k, { name, n: 1 });
    }
  }
  return [...count.values()].sort((a, c) => c.n - a.n).map((c) => c.name);
}

/** Variable journey: one watched variable's value or band after each step that set it. */
export function variableJourney(agg: TraceAggregate, graph: FlowGraph, variable: string): SankeyModel {
  const b = new Builder();
  const key = variable.toLowerCase();
  const ranks = graphRanks(graph);
  // Per record: the last value row at each node that wrote one.
  const perRecord = new Map<number, Array<{ nodeId: string; label: string; num: number | null; chr: string | null }>>();
  for (const i of tracedRecords(agg)) {
    const steps: Array<{ nodeId: string; label: string; num: number | null; chr: string | null }> = [];
    for (const v of agg.visitsOf[i]!) {
      const rows = v.values.filter((r) => r.id.toLowerCase() === key);
      if (rows.length === 0) continue;
      const last = rows[rows.length - 1];
      steps.push({ nodeId: v.nodeId, label: v.label, num: last.num, chr: last.chr });
    }
    if (steps.length > 0) perRecord.set(i, steps);
  }
  const all = [...perRecord.values()].flat();
  const band = bander(all);
  const order = [...new Set(all.map((s) => s.nodeId))].sort((a, c) => (ranks.get(a) ?? 0) - (ranks.get(c) ?? 0));
  const columnOf = new Map(order.map((id, c) => [id, c + 1]));
  const labels = new Map(all.map((s) => [s.nodeId, s.label]));
  const start = b.node('start', 'Records with a value', 0, 'start');
  for (const [i, steps] of perRecord) {
    const ids = [start];
    for (const s of steps) {
      const v = band.band(s.num, s.chr);
      ids.push(b.node(`${s.nodeId}=${v}`, v, columnOf.get(s.nodeId)!, 'value', s.nodeId));
    }
    b.pass(i, ids);
  }
  const without = tracedRecords(agg).length - perRecord.size;
  const notes = without > 0 ? [`${plural(without, 'traced record')} wrote no value row for ${variable}.`] : [];
  return b.build(['Start', ...order.map((id) => `After ${labels.get(id) ?? id}`)], notes);
}

/**
 * Collapse straight stretches: a node whose records all go on to one node
 * that has no other way in becomes one node with it ("A › B"). Columns
 * are worked out again, so the result has no column titles.
 */
export function collapseStretches(model: SankeyModel): SankeyModel {
  const nodes = new Map(model.nodes.map((n) => [n.id, { ...n, flowNodeIds: [...n.flowNodeIds] }]));
  let links = model.links.map((l) => ({ ...l }));
  for (;;) {
    const outOf = new Map<string, typeof links>();
    const into = new Map<string, typeof links>();
    for (const l of links) {
      (outOf.get(l.source) ?? outOf.set(l.source, []).get(l.source)!).push(l);
      (into.get(l.target) ?? into.set(l.target, []).get(l.target)!).push(l);
    }
    const merge = links.find((l) => {
      const a = nodes.get(l.source)!;
      const t = nodes.get(l.target)!;
      return (
        a.tone !== 'start' && t.tone !== 'outcome' && t.tone !== 'reason' && a.tone === t.tone &&
        outOf.get(a.id)?.length === 1 && into.get(t.id)?.length === 1 &&
        l.records.length === a.records.length && l.records.length === t.records.length
      );
    });
    if (!merge) break;
    const a = nodes.get(merge.source)!;
    const t = nodes.get(merge.target)!;
    a.label = `${a.label} › ${t.label}`;
    a.flowNodeIds.push(...t.flowNodeIds);
    nodes.delete(t.id);
    links = links.filter((l) => l !== merge).map((l) => (l.source === t.id ? { ...l, source: a.id, id: `${a.id}→${l.target}` } : l));
  }
  // Columns again: one more than the furthest node feeding in.
  const incoming = new Map<string, string[]>();
  for (const l of links) (incoming.get(l.target) ?? incoming.set(l.target, []).get(l.target)!).push(l.source);
  const column = new Map<string, number>();
  const colOf = (id: string, guard = 0): number => {
    const known = column.get(id);
    if (known !== undefined) return known;
    const c = guard > nodes.size ? 0 : Math.max(-1, ...(incoming.get(id) ?? []).map((s) => colOf(s, guard + 1))) + 1;
    column.set(id, c);
    return c;
  };
  const out = [...nodes.values()];
  for (const n of out) n.column = colOf(n.id);
  // The last column (outcomes, reasons) stays last.
  const last = Math.max(0, ...out.map((n) => n.column));
  for (const n of out) if (n.tone === 'outcome' || n.tone === 'reason') n.column = n.tone === 'reason' ? last : Math.min(n.column, last);
  const lastOutcome = Math.max(-1, ...out.filter((n) => n.tone === 'outcome').map((n) => n.column));
  if (lastOutcome >= 0) for (const n of out) if (n.tone === 'outcome') n.column = lastOutcome;
  return { ...model, columns: Array.from({ length: last + 1 }, () => null), nodes: out, links };
}

/* ---- Exports ---- */

/** Node names that are unique across the model: a repeated label gets its column. */
function exportNames(model: SankeyModel): Map<string, string> {
  const count = new Map<string, number>();
  for (const n of model.nodes) count.set(n.label, (count.get(n.label) ?? 0) + 1);
  const names = new Map<string, string>();
  for (const n of model.nodes) {
    const col = model.columns[n.column] ?? `step ${n.column + 1}`;
    names.set(n.id, (count.get(n.label) ?? 0) > 1 ? `${n.label} (${col})` : n.label);
  }
  return names;
}

const csvCell = (v: string | number): string => {
  const s = String(v);
  // A leading =, +, - or @ would be read as a formula by spreadsheet programs.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** One row per link: from, to, and the records that passed. */
export function sankeyCsv(model: SankeyModel): string {
  const names = exportNames(model);
  const col = (id: string) => {
    const n = model.nodes.find((x) => x.id === id);
    return n ? (model.columns[n.column] ?? String(n.column + 1)) : '';
  };
  const rows: Array<Array<string | number>> = [['Source', 'Source column', 'Target', 'Target column', 'Records']];
  for (const l of model.links) rows.push([names.get(l.source) ?? l.source, col(l.source), names.get(l.target) ?? l.target, col(l.target), l.records.length]);
  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}

/** A Mermaid sankey-beta block (Mermaid 10.3 or later). */
export function sankeyMermaid(model: SankeyModel): string {
  const names = exportNames(model);
  // Mermaid reads the rows as CSV: quote a name with a comma or a quote.
  const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/\n/g, ' ').replace(/"/g, '""')}"` : s);
  const lines = ['```mermaid', 'sankey-beta', ''];
  for (const l of model.links) lines.push(`${cell(names.get(l.source) ?? l.source)},${cell(names.get(l.target) ?? l.target)},${l.records.length}`);
  lines.push('```');
  return lines.join('\n');
}

/** A Markdown page for the view: title, the Mermaid diagram, and what it leaves out. */
export function sankeyMarkdown(model: SankeyModel, title: string): string {
  const out = [`## ${title.replace(/\n/g, ' ')}`, '', `Records drawn: ${model.total.toLocaleString()}`, '', sankeyMermaid(model)];
  if (model.notes.length > 0) out.push('', ...model.notes.map((n) => `- ${n}`));
  return out.join('\n') + '\n';
}
