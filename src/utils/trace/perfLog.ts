// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The node path of a decision, read from a SAS Container Runtime log.
 *
 * With the logger App.tk.SID.Perf at DEBUG, the code SAS Intelligent
 * Decisioning generates writes one line per node it ran (package, node name,
 * the flow step ID, the node's duration in seconds) and one line with the
 * total when the decision ends:
 *
 *   … DEBUG App.tk.SID.Perf   pkg execute - Package Name: P, Node Name: N, Node ID: <step ID>, NODE DURATION:0.00024
 *   … DEBUG App.tk.SID.Perf   pkg execute - Package Name: P, TOTAL DURATION:0.00155
 *
 * The lines carry no request ID, so the path of one request can be told
 * apart only when nothing else ran in between: the caller marks the log
 * before the request and takes what was written after the mark. Branch and
 * condition nodes write no line. Nothing here interprets the decision; the
 * lines are listed as the runtime wrote them.
 */

export interface PerfNode {
  name: string;
  /** The flow step ID. */
  stepId: string;
  /** Seconds, as logged. */
  seconds: number;
  /** Runs of other packages (sub-decisions) that ended just before this node's line. */
  inner: PerfRun[];
}

export interface PerfRun {
  packageName: string;
  nodes: PerfNode[];
  /** Seconds, from the TOTAL DURATION line. */
  totalSeconds: number;
}

const NODE_RE = /App\.tk\.SID\.Perf\b.*?Package Name:\s*(.*?),\s*Node Name:\s*(.*?),\s*Node ID:\s*([^,\s]+),\s*NODE DURATION:\s*([-+0-9.eE]+)/;
const TOTAL_RE = /App\.tk\.SID\.Perf\b.*?Package Name:\s*(.*?),\s*TOTAL DURATION:\s*([-+0-9.eE]+)/;

const seconds = (text: string): number => {
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Every complete decision run in the text, outermost runs only, in order. A
 * run of another package that ends while a run is open is a sub-decision:
 * it is attached to the next node line of the open run (the sub-decision
 * node, which ends after it). Node lines with no total yet (a run still
 * being written) are left out.
 */
export function parsePerfLog(text: string): PerfRun[] {
  const runs: PerfRun[] = [];
  // Open runs by package, in the order they started.
  const open = new Map<string, { nodes: PerfNode[]; pending: PerfRun[] }>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('App.tk.SID.Perf')) continue;
    const node = NODE_RE.exec(line);
    if (node) {
      const [, pkg, name, stepId, secs] = node;
      let run = open.get(pkg);
      if (!run) {
        run = { nodes: [], pending: [] };
        open.set(pkg, run);
      }
      run.nodes.push({ name, stepId, seconds: seconds(secs), inner: run.pending });
      run.pending = [];
      continue;
    }
    const total = TOTAL_RE.exec(line);
    if (!total) continue;
    const [, pkg, secs] = total;
    const run = open.get(pkg);
    open.delete(pkg);
    const done: PerfRun = { packageName: pkg, nodes: run?.nodes ?? [], totalSeconds: seconds(secs) };
    if (run && run.pending.length > 0) {
      // Sub-decisions after the last node line: keep them at the end.
      done.nodes.push(...run.pending.map((r) => ({ name: r.packageName, stepId: '', seconds: r.totalSeconds, inner: [r] })));
    }
    // The run started last among the open ones is the caller.
    const caller = [...open.values()].pop();
    if (caller) caller.pending.push(done);
    else runs.push(done);
  }
  return runs;
}

/** Lines kept as the mark: enough that the same run of lines does not occur twice. */
const MARK_LINES = 20;

const nonEmptyLines = (text: string): string[] => text.split(/\r?\n/).filter((l) => l.trim() !== '');

/**
 * The mark before a request: the last lines of the log, or null when the log
 * is empty. Several lines, because the engine's timestamps can be whole
 * seconds and one line could repeat.
 */
export function logMark(text: string): string[] | null {
  const lines = nonEmptyLines(text);
  return lines.length > 0 ? lines.slice(-MARK_LINES) : null;
}

export type PathAfterMark =
  | { kind: 'one'; run: PerfRun }
  /** No complete run after the mark: the logger is off, or the image is not a decision. */
  | { kind: 'none' }
  /** More than one run after the mark: another request ran at the same time. */
  | { kind: 'several'; count: number }
  /** The mark is no longer in the text read: too much was logged in between. */
  | { kind: 'markLost' };

/** The decision run written after the mark (logMark of the log read before the request). */
export function pathAfterMark(text: string, mark: readonly string[] | null): PathAfterMark {
  let after = nonEmptyLines(text);
  if (mark !== null && mark.length > 0) {
    let at = -1;
    for (let end = after.length - 1; end >= mark.length - 1 && at < 0; end--) {
      if (mark.every((line, i) => after[end - mark.length + 1 + i] === line)) at = end;
    }
    if (at < 0) return { kind: 'markLost' };
    after = after.slice(at + 1);
  }
  const runs = parsePerfLog(after.join('\n'));
  if (runs.length === 0) return { kind: 'none' };
  if (runs.length > 1) return { kind: 'several', count: runs.length };
  return { kind: 'one', run: runs[0] };
}

/** The logger variable that turns the node lines on. */
export const NODE_PATH_LOGGER = 'SAS_SCR_LOG_LEVEL_App.tk.SID.Perf';

/** Whether a logger level writes the node lines (DEBUG or TRACE). */
export const levelLogsNodes = (value: string | undefined): boolean => /^(DEBUG|TRACE)$/i.test((value ?? '').trim());
