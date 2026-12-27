// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The part of the page a trace view fills: its card, the batch Sankey, or the flow page. */
export const TRACE_VIEW_SCOPE = '.trace-bench, .batch-sankey, .flow-detail';

/**
 * Move the focus to the diagram (marked data-trace-view) of the view `from`
 * is in, for a control that is about to disappear.
 */
export function focusTraceView(from: Element | null): void {
  from?.closest(TRACE_VIEW_SCOPE)?.querySelector<HTMLElement>('[data-trace-view]')?.focus({ preventScroll: true });
}
