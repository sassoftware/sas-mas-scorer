// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Frames for the flow player: one per step a person would recognise, in
 * the order the run took. Trace marker nodes get no frame of their own;
 * the path through them is drawn with the next step.
 */

import type { TraceRow } from './contract';
import type { ExplainLine } from './explain';
import type { ReplayResult } from './replay';

export interface PlayFrame {
  /** Position in replay.steps. */
  stepIndex: number;
  nodeId: string;
  label: string;
  /** What the explanation says about this node. */
  lines: ExplainLine[];
  /** Nodes on the path up to and including this one. */
  visited: ReadonlySet<string>;
  /** Edges on the path up to this node. */
  edges: ReadonlySet<string>;
  /** Watched values written so far: the latest value of each variable, in the order first written. */
  values: ReadonlyMap<string, TraceRow>;
}

export function buildFrames(replay: ReplayResult, lines: readonly ExplainLine[]): PlayFrame[] {
  const byNode = new Map<string, ExplainLine[]>();
  for (const l of lines) {
    const list = byNode.get(l.nodeId);
    if (list) list.push(l);
    else byNode.set(l.nodeId, [l]);
  }

  const frames: PlayFrame[] = [];
  const visited = new Set<string>();
  const edges = new Set<string>();
  const values = new Map<string, TraceRow>();
  // Explanation lines for a node with several frames (a node passed twice)
  // are shown with its first frame only.
  const shown = new Set<string>();

  replay.steps.forEach((step, i) => {
    visited.add(step.nodeId);
    for (const v of step.values) values.set(v.id.toLowerCase(), v);
    if (!step.marker) {
      const own = shown.has(step.nodeId) ? [] : (byNode.get(step.nodeId) ?? []);
      shown.add(step.nodeId);
      frames.push({
        stepIndex: i,
        nodeId: step.nodeId,
        label: step.label,
        lines: own,
        visited: new Set(visited),
        edges: new Set(edges),
        values: new Map(values),
      });
    }
    if (step.edgeId) edges.add(step.edgeId);
  });

  // The stop note belongs to the last node reached, even when that is a marker.
  const stopLines = lines.filter((l) => !frames.some((f) => f.nodeId === l.nodeId));
  if (stopLines.length > 0 && frames.length > 0) {
    const last = frames[frames.length - 1];
    frames[frames.length - 1] = { ...last, lines: [...last.lines, ...stopLines] };
  }
  return frames;
}
