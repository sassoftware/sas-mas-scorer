// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What every part of the Profile view needs to know, passed down as one
 * object: the shared catalog profile, the governance read, the record
 * versions, which version is compared (if any), and how to open a column.
 */

import type { Governance } from '../../../api/tables/catalog';
import type { Classification, ProfileVersion } from '../../../api/tables/profile';
import type { TableRef } from '../../../utils/tables/tableKey';
import type { CatalogProfile } from '../useCatalogProfile';
import type { ChartMark } from '../profileCharts';
import type { VersionRow } from './model';

export interface ProfileCtx {
  table: TableRef;
  cat: CatalogProfile;
  g: Governance;
  /** The latest analysis (what the view shows). */
  latest: ProfileVersion;
  /** The analysis before it, for "since" marks in the default view. */
  previous: ProfileVersion | null;
  /** Every record version, newest first. */
  rows: VersionRow[];
  current: VersionRow | null;
  /** Compare mode: the version compared with; null otherwise. */
  compare: VersionRow | null;
  /** The compared version's analysis when it differs from the latest (metrics can be compared). */
  before: ProfileVersion | null;
  /** Analyses oldest first, for charts. */
  chrono: ProfileVersion[];
  /** Where review status or description changed. */
  marks: ChartMark[];
  openColumn: (name: string) => void;
  /** Every classification the catalog knows, by id (labels for a column's own classification). */
  choices: Map<string, Classification>;
}
