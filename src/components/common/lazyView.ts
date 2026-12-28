// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createElement, lazy } from 'react';
import type { ComponentProps, ComponentType, FC } from 'react';

// Resets of the views whose code failed to load since the last reset.
const failedViews = new Set<() => void>();

/**
 * React.lazy for a page, except that a failed download can be tried again:
 * React.lazy keeps a rejected import for good, so after resetFailedViews()
 * the view asks its loader once more. It never swaps by itself: a render
 * retried right after the failure would then import in an endless loop.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the bound React.lazy uses
export function lazyView<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): FC<ComponentProps<T>> {
  const create = () =>
    lazy(() =>
      loader().catch((err: unknown) => {
        failedViews.add(reset);
        throw err;
      })
    );
  let current = create();
  const reset = () => {
    current = create();
  };
  return function LazyView(props) {
    return createElement(current as ComponentType<ComponentProps<T>>, props);
  };
}

/** Let every view whose code failed to load be downloaded again on its next render. */
export function resetFailedViews(): void {
  failedViews.forEach((reset) => reset());
  failedViews.clear();
}
