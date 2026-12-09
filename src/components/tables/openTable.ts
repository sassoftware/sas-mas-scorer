// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createContext } from 'react';
import type { TableRef } from '../../utils/tables/tableKey';
import type { TableMeta } from './SourceTree';

/**
 * Opens a table in a tab of the Tables page (given by the page). In a module
 * of its own, so the page does not load the glossary views to provide it.
 */
export const OpenTableContext = createContext<((ref: TableRef, meta: TableMeta) => void) | null>(null);
