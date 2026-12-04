// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Rules Import "Add trace actions": the rows of the decision trace's entry
 * rule, put first in every rule set of the file. The trace actions of the
 * other rules cannot travel in the CSV (the rule import refuses `if` in an
 * action, so they could not wait for the trace level); they are written
 * through the rules API once the import has run (api/traceImport.ts).
 */

import { ENTRY_RULE_NAME, IMPORT_ENTRY_DESCRIPTION, IMPORT_ENTRY_ROWS } from '../trace/generator';
import { COL } from './constants';
import { groupRuleSets } from './validate';

const isEntryRow = (row: string[]): boolean => row[COL.RULE_NM].trim().toLowerCase() === ENTRY_RULE_NAME.toLowerCase();

/** Whether the rows of a rule set include the trace entry rule. */
export const hasTraceEntry = (rows: string[][], rowIndexes: readonly number[]): boolean =>
  rowIndexes.some((r) => rows[r] !== undefined && isEntryRow(rows[r]));

export interface AddTraceRowsResult {
  rows: string[][];
  /** Rule sets that got the entry rule. */
  added: number;
  /** Rule sets that had it already. */
  already: number;
}

/**
 * The rows with the trace entry rule first in every rule set that lacks it:
 * its rows go before the rule set's first row, as rule 1, and every other
 * rule of that rule set moves one sequence number up. Rows are otherwise
 * kept as they are, in order.
 */
export function addTraceRows(rows: string[][]): AddTraceRowsResult {
  const groups = groupRuleSets(rows);
  const before = new Map<number, string[][]>();
  const shifted = new Set<number>();
  let added = 0;
  let already = 0;
  for (const group of groups) {
    if (hasTraceEntry(rows, group.rowIndexes)) {
      already++;
      continue;
    }
    added++;
    const first = rows[group.rowIndexes[0]];
    const entry = IMPORT_ENTRY_ROWS.map((e) => {
      const row = new Array<string>(first.length).fill('');
      row[COL.RULESET_ID] = first[COL.RULESET_ID];
      row[COL.RULESET_NM] = first[COL.RULESET_NM];
      row[COL.FOLDER_PATH] = first[COL.FOLDER_PATH];
      row[COL.RULESET_DESC] = first[COL.RULESET_DESC];
      row[COL.RULE_NM] = ENTRY_RULE_NAME;
      row[COL.RULE_DESC] = IMPORT_ENTRY_DESCRIPTION;
      row[COL.RULE_SEQ_NO] = '1';
      row[COL.CONDITIONAL] = 'if';
      row[COL.RECORD_RULE_FIRED_FLAG] = 'N';
      row[COL.DATATYPE] = e.datatype;
      row[COL.LHS_TERM] = e.term;
      row[COL.EXPRESSION] = e.expression;
      row[COL.EXPRESSION_TYPE] = e.type;
      row[COL.EXPRESSION_ORDER] = String(e.order);
      return row;
    });
    before.set(group.rowIndexes[0], entry);
    group.rowIndexes.forEach((r) => shifted.add(r));
  }
  if (added === 0) return { rows, added, already };

  const out: string[][] = [];
  rows.forEach((row, r) => {
    const entry = before.get(r);
    if (entry) out.push(...entry);
    const seq = row[COL.RULE_SEQ_NO].trim();
    if (shifted.has(r) && /^\d+$/.test(seq) && Number(seq) > 0) {
      const next = [...row];
      next[COL.RULE_SEQ_NO] = String(Number(seq) + 1);
      out.push(next);
    } else {
      out.push(row);
    }
  });
  return { rows: out, added, already };
}
