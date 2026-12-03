// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The trace level last picked for a module, per server. Kept in localStorage
// so it survives a restart; a blocked store just remembers nothing and the
// default (Full) applies.

import { getSasViyaUrl } from '../../config';
import { DEFAULT_TRACE_LEVEL, TRACE_LEVELS } from './contract';

const PREFIX = 'mas-scorer:trace-level:';

const key = (moduleId: string): string => `${PREFIX}${getSasViyaUrl()}|${moduleId}`;

const isLevel = (n: number): boolean => TRACE_LEVELS.some((l) => l.value === n);

export function readTraceLevel(moduleId: string): number {
  try {
    const stored = localStorage.getItem(key(moduleId));
    return stored !== null && isLevel(Number(stored)) ? Number(stored) : DEFAULT_TRACE_LEVEL;
  } catch {
    return DEFAULT_TRACE_LEVEL;
  }
}

export function writeTraceLevel(moduleId: string, level: number): void {
  if (!isLevel(level)) return;
  try {
    localStorage.setItem(key(moduleId), String(level));
  } catch {
    /* blocked: the default applies next time */
  }
}
