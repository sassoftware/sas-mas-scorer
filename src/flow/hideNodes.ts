// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Edge, Node } from '@xyflow/react';

/**
 * The graph without the nodes `hide` picks, each edge into a hidden node
 * carried on to the first shown node after it. The carried edge keeps its
 * ID, label and source, so what is drawn on an edge (a played path, a count
 * of records) still finds it; an edge that fans out to several shown nodes
 * gets one copy per node, the first with the original ID.
 */
export function spliceOutNodes<D extends Record<string, unknown>>(
  nodes: Node<D>[],
  edges: Edge[],
  hide: (node: Node<D>) => boolean,
): { nodes: Node<D>[]; edges: Edge[]; hidden: ReadonlySet<string> } {
  const hidden = new Set(nodes.filter(hide).map((n) => n.id));
  if (hidden.size === 0) return { nodes, edges, hidden };

  const out = new Map<string, Edge[]>();
  for (const e of edges) {
    const list = out.get(e.source);
    if (list) list.push(e);
    else out.set(e.source, [e]);
  }
  // The shown nodes reached from a node through hidden nodes only.
  const shownAfter = (target: string, seen: Set<string>): string[] => {
    if (!hidden.has(target)) return [target];
    if (seen.has(target)) return [];
    seen.add(target);
    return (out.get(target) ?? []).flatMap((e) => shownAfter(e.target, seen));
  };

  const kept: Edge[] = [];
  for (const e of edges) {
    if (hidden.has(e.source)) continue;
    const targets = [...new Set(shownAfter(e.target, new Set()))];
    targets.forEach((target, i) => {
      if (target === e.target) {
        kept.push(e);
        return;
      }
      const carried: Edge = { ...e, id: i === 0 ? e.id : `${e.id}~${target}`, target };
      delete carried.targetHandle;
      kept.push(carried);
    });
  }
  return { nodes: nodes.filter((n) => !hidden.has(n.id)), edges: kept, hidden };
}
