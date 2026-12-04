// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure client-side validation engine for the rule-set CSV.
 * All functions are synchronous and side-effect free; the page recomputes
 * validateRows() on every edit via useMemo.
 */

import { isTraceVariableName } from '../trace/contract';
import {
  RULE_CSV_COLUMNS,
  RuleCsvColumn,
  CellIssue,
  HeaderMapResult,
  RuleSetGroup,
  IssueSeverity,
} from '../../types/rulesImport';
import {
  COL,
  MAX_LEN,
  CONDITIONALS,
  DATATYPES,
  DATATYPE_DISPLAY,
  EXPRESSION_TYPES,
  ACTION_TYPES,
  FLAG_VALUES,
  GUID_RE,
  LHS_TERM_RE,
  DS2_RESERVED,
  LARGE_FILE_WARN_ROWS,
} from './constants';

/** Header names accepted for the rejection-reason column of a round-tripped reject file. */
const REASON_HEADERS = ['reason', 'rejection reason', 'rejection_reason', 'reject_reason'];

const makeIssue = (
  ruleId: string,
  row: number,
  col: number | null,
  severity: IssueSeverity,
  message: string,
  ruleSetKey?: string
): CellIssue => ({ ruleId, row, col, severity, source: 'client', message, ruleSetKey });

/** Map a header row to canonical column indexes (case-insensitive, trimmed). */
export function mapHeader(headerRow: string[]): HeaderMapResult {
  const issues: CellIssue[] = [];
  const normalized = headerRow.map((h) => h.trim().toLowerCase());
  const colMap: number[] = RULE_CSV_COLUMNS.map(() => -1);
  const missing: RuleCsvColumn[] = [];
  const extras: string[] = [];
  let hasReasonColumn = false;

  const seen = new Map<string, number>();
  normalized.forEach((name, idx) => {
    if (name === '') return;
    if (seen.has(name)) {
      issues.push(
        makeIssue('F-04', -1, null, 'error', `Duplicate column name "${headerRow[idx].trim()}" (names are matched case-insensitively).`)
      );
      return;
    }
    seen.set(name, idx);
    const canonical = (RULE_CSV_COLUMNS as readonly string[]).indexOf(name);
    if (canonical >= 0) {
      colMap[canonical] = idx;
    } else if (REASON_HEADERS.includes(name)) {
      hasReasonColumn = true;
    } else {
      extras.push(headerRow[idx].trim());
    }
  });

  RULE_CSV_COLUMNS.forEach((name, canonical) => {
    if (colMap[canonical] === -1) missing.push(name);
  });

  if (missing.length > 0) {
    issues.push(
      makeIssue('F-02', -1, null, 'error', `Missing required column(s): ${missing.join(', ')}. Expected the 15-column SAS Intelligent Decisioning rule-set format.`)
    );
  }
  if (extras.length > 0) {
    issues.push(makeIssue('F-03', -1, null, 'warning', `Unknown column(s) ignored: ${extras.join(', ')}.`));
  }

  const hasDuplicates = issues.some((i) => i.ruleId === 'F-04');
  return { ok: missing.length === 0 && !hasDuplicates, colMap, missing, extras, hasReasonColumn, issues };
}

/**
 * Reorder parsed file rows into canonical 15-column grid rows.
 * Short rows are padded (MISSOVER semantics, like the SAS macro); rows with
 * MORE cells than the header signal an unquoted delimiter and get F-05.
 */
export function loadRows(
  fileRows: string[][],
  map: HeaderMapResult,
  headerWidth: number
): { rows: string[][]; issues: CellIssue[] } {
  const issues: CellIssue[] = [];
  const rows: string[][] = [];

  for (let i = 1; i < fileRows.length; i++) {
    const raw = fileRows[i];
    // Skip fully empty records (trailing blank lines)
    if (raw.every((cell) => cell.trim() === '')) continue;
    const gridRow = RULE_CSV_COLUMNS.map((_, canonical) => {
      const src = map.colMap[canonical];
      return src >= 0 && src < raw.length ? raw[src] : '';
    });
    if (raw.length > headerWidth) {
      issues.push(
        makeIssue('F-05', rows.length, null, 'error', `Row has ${raw.length} fields; expected ${headerWidth}. Check for an unquoted comma or quote in a field.`)
      );
    }
    rows.push(gridRow);
  }

  if (rows.length === 0) {
    issues.push(makeIssue('F-01', -1, null, 'error', 'File is empty or has no data rows.'));
  } else if (rows.length > LARGE_FILE_WARN_ROWS) {
    issues.push(
      makeIssue('F-06', -1, null, 'warning', `Large file (${rows.length} rows) — the grid is paginated; consider splitting the import.`)
    );
  }
  return { rows, issues };
}

/** Normalized grouping key for a rule set (folder path + name). */
export function ruleSetKey(folderPath: string, name: string): string {
  return `${folderPath.trim().toLowerCase()}\u0000${name.trim().toLowerCase()}`;
}

export function groupRuleSets(rows: string[][]): RuleSetGroup[] {
  const groups = new Map<string, RuleSetGroup>();
  rows.forEach((row, r) => {
    const key = ruleSetKey(row[COL.FOLDER_PATH], row[COL.RULESET_NM]);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        name: row[COL.RULESET_NM].trim(),
        folderPath: row[COL.FOLDER_PATH].trim(),
        rowIndexes: [],
        ruleCount: 0,
        rulesetId: null,
      };
      groups.set(key, group);
    }
    if (group.rulesetId === null && row[COL.RULESET_ID].trim() !== '') {
      group.rulesetId = row[COL.RULESET_ID].trim();
    }
    group.rowIndexes.push(r);
  });
  for (const group of groups.values()) {
    const ruleIds = new Set<string>();
    group.rowIndexes.forEach((r) => {
      ruleIds.add(`${rows[r][COL.RULE_SEQ_NO].trim()}:${rows[r][COL.RULE_NM].trim().toLowerCase()}`);
    });
    group.ruleCount = ruleIds.size;
  }
  return Array.from(groups.values());
}

/**
 * Fully empty ACTION row: no datatype, term or expression.
 * The official CSV doc example includes one — accepted by the service.
 */
export function isBlankActionRow(row: string[]): boolean {
  const exprType = row[COL.EXPRESSION_TYPE].trim().toUpperCase();
  const expr = row[COL.EXPRESSION].trim();
  return (
    ACTION_TYPES.has(exprType) &&
    row[COL.DATATYPE].trim() === '' &&
    row[COL.LHS_TERM].trim() === '' &&
    (expr === '' || expr === '""')
  );
}

/**
 * Row whose expression stands on its own, with no assignment target: a free-form
 * condition (`sum(a,b) > 5000`) or an advanced action (`DATAGRID_TOPN(...)`,
 * ACTIONADVANCEDLIST). These carry no term and usually no datatype — 39% of the rows
 * of a real environment export — so neither may be required.
 */
export function isExpressionOnlyRow(row: string[]): boolean {
  return row[COL.LHS_TERM].trim() === '';
}

const isPositiveInt = (value: string): boolean => /^\d+$/.test(value.trim()) && parseInt(value, 10) >= 1;

/** Scan an expression, ignoring single-quoted spans ('' = escaped quote). */
const scanExpression = (expr: string): { parenBalance: number; parenNegative: boolean; unclosedQuote: boolean } => {
  let depth = 0;
  let negative = false;
  let inQuote = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inQuote) {
      if (ch === "'") {
        if (expr[i + 1] === "'") i++;
        else inQuote = false;
      }
    } else if (ch === "'") {
      inQuote = true;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) negative = true;
    }
  }
  return { parenBalance: depth, parenNegative: negative, unclosedQuote: inQuote };
};

/** Identifiers outside quoted spans, excluding function calls and expression keywords. */
const EXPRESSION_KEYWORDS = new Set(['in', 'like', 'and', 'or', 'not', 'missing', 'between', 'true', 'false', 'if', 'then', 'else']);
const findUppercaseVariables = (expr: string): string[] => {
  // Blank out quoted spans so their content is not scanned
  const unquoted = expr.replace(/'(?:[^']|'')*'/g, (m) => ' '.repeat(m.length));
  const found: string[] = [];
  const re = /[A-Za-z_][A-Za-z0-9_]*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(unquoted)) !== null) {
    const word = match[0];
    const after = unquoted.slice(match.index + word.length).match(/^\s*\(/);
    if (after) continue; // function call — functions are case-insensitive
    if (EXPRESSION_KEYWORDS.has(word.toLowerCase())) continue;
    if (word.length > 1 && /[A-Z]/.test(word)) found.push(word);
  }
  return found;
};

/**
 * Per-row check results, keyed by the row array itself. Editing one cell
 * replaces only that row's array (the page maps unedited rows through by
 * identity), so on a keystroke every other row is a cache hit and the
 * expensive expression scans run for one row instead of the whole file.
 * The row index is stored too: a hit is only valid at the index it was
 * computed for, because issues carry their row number.
 */
const rowIssueCache = new WeakMap<string[], { row: number; issues: CellIssue[] }>();

/** Per-cell checks for one row (everything that needs no other row). */
const validateRowCells = (row: string[], r: number): CellIssue[] => {
  const issues: CellIssue[] = [];
  const push = (ruleId: string, row: number, col: number | null, severity: IssueSeverity, message: string, key?: string) =>
    issues.push(makeIssue(ruleId, row, col, severity, message, key));

  const rulesetNm = row[COL.RULESET_NM].trim();
  const folder = row[COL.FOLDER_PATH].trim();
  const ruleNm = row[COL.RULE_NM].trim();
  const blankAction = isBlankActionRow(row);
  const expressionOnly = isExpressionOnlyRow(row);

  if (rulesetNm === '') push('C-01', r, COL.RULESET_NM, 'error', 'Rule set name is required.');
  else if (rulesetNm.length > MAX_LEN.ruleset_nm) push('C-02', r, COL.RULESET_NM, 'error', `Rule set name exceeds ${MAX_LEN.ruleset_nm} characters.`);

  // SAS exports legitimately leave this blank; the service resolves the location itself.
  if (folder === '') push('C-03', r, COL.FOLDER_PATH, 'warning', 'Folder path is blank — supply one if the service cannot resolve where the rule set belongs.');
  else {
    if (!folder.startsWith('/') || folder.includes('\\'))
      push('C-04', r, COL.FOLDER_PATH, 'error', 'Folder path must start with "/" and use forward slashes.');
    if (folder.length > MAX_LEN.folder_path) push('C-05', r, COL.FOLDER_PATH, 'error', `Folder path exceeds ${MAX_LEN.folder_path} characters.`);
  }

  const rulesetId = row[COL.RULESET_ID].trim();
  if (rulesetId !== '' && !GUID_RE.test(rulesetId))
    push('C-06', r, COL.RULESET_ID, 'error', 'Not a valid 36-character GUID (leave blank to let the service assign one).');
  const ruleId = row[COL.RULE_ID].trim();
  if (ruleId !== '' && !GUID_RE.test(ruleId))
    push('C-07', r, COL.RULE_ID, 'error', 'Not a valid 36-character GUID (leave blank to let the service assign one).');

  if (row[COL.RULESET_DESC].length > MAX_LEN.ruleset_desc)
    push('C-08', r, COL.RULESET_DESC, 'warning', `Description exceeds ${MAX_LEN.ruleset_desc} characters and may be truncated.`);
  if (row[COL.RULE_DESC].length > MAX_LEN.rule_desc)
    push('C-08', r, COL.RULE_DESC, 'warning', `Description exceeds ${MAX_LEN.rule_desc} characters and may be truncated.`);

  if (ruleNm === '') push('C-09', r, COL.RULE_NM, 'error', 'Rule name is required.');
  else if (ruleNm.length > MAX_LEN.rule_nm) push('C-10', r, COL.RULE_NM, 'error', `Rule name exceeds ${MAX_LEN.rule_nm} characters.`);

  if (!isPositiveInt(row[COL.RULE_SEQ_NO]))
    push('C-11', r, COL.RULE_SEQ_NO, 'error', 'Rule sequence number must be a positive integer (starting at 1).');

  const conditional = row[COL.CONDITIONAL].trim().toLowerCase();
  if (conditional === 'else')
    push('C-15', r, COL.CONDITIONAL, 'error', 'The rule import does not accept else (only if, elseif and or). Use elseif with no conditions: SAS Intelligent Decisioning runs it as else. Auto-fix formatting makes the change.');
  else if (!(CONDITIONALS as readonly string[]).includes(conditional))
    push('C-12', r, COL.CONDITIONAL, 'error', 'Must be one of if, elseif, or.');

  const flag = row[COL.RECORD_RULE_FIRED_FLAG].trim().toUpperCase();
  if (!(FLAG_VALUES as readonly string[]).includes(flag))
    push('C-13', r, COL.RECORD_RULE_FIRED_FLAG, 'error', 'Must be Y or N.');

  if (blankAction) {
    push('E-03', r, COL.DATATYPE, 'warning', 'Empty ACTION row (blank datatype, term, and expression) — accepted by the service but does nothing.');
  } else {
    const datatype = row[COL.DATATYPE].trim().toLowerCase();
    const lhs = row[COL.LHS_TERM].trim();

    // A datatype is only meaningful when something is being assigned; validate it
    // whenever one is present, and require one only for rows that name a term.
    if (!expressionOnly || datatype !== '') {
      if (!(DATATYPES as readonly string[]).includes(datatype))
        push('C-14', r, COL.DATATYPE, 'error', 'Must be one of string, decimal, integer, date, datetime, dataGrid, boolean.');
    }

    if (!expressionOnly) {
      if (!LHS_TERM_RE.test(lhs))
        push('N-01', r, COL.LHS_TERM, 'error', `"${lhs}" is not a valid term name (letter or underscore, then letters/digits/underscores, max 32 characters).`);
      else if (lhs.toUpperCase() === '_N_')
        push('N-03', r, COL.LHS_TERM, 'error', '"_N_" cannot be used as a term name.');
      else if (DS2_RESERVED.has(lhs.toUpperCase()))
        push('N-02', r, COL.LHS_TERM, 'error', `"${lhs}" is a DS2 reserved word and cannot be used as a term name.`);
    }

    const expr = row[COL.EXPRESSION];
    const exprTrim = expr.trim();
    if (exprTrim === '') push('C-19', r, COL.EXPRESSION, 'error', 'Expression is required (use "." for a missing value).');
    else {
      if (expr.length > MAX_LEN.expression)
        push('C-20', r, COL.EXPRESSION, 'warning', `Expression is longer than ${MAX_LEN.expression} characters — the import service accepts this, but the %DCM_IMPORT_RULESET macro would truncate it.`);
      const scan = scanExpression(expr);
      if (scan.parenBalance !== 0 || scan.parenNegative)
        push('E-01', r, COL.EXPRESSION, 'error', 'Unbalanced parentheses in expression.');
      if (scan.unclosedQuote)
        push('E-02', r, COL.EXPRESSION, 'error', "Unbalanced single quotes in expression (escape a literal quote as '').");

      const exprType = row[COL.EXPRESSION_TYPE].trim().toUpperCase();
      if (!scan.unclosedQuote && datatype === 'string' && ACTION_TYPES.has(exprType) && exprTrim !== '.') {
        const looksQuoted = exprTrim.includes("'");
        const looksIdentifier = /^[A-Za-z_][A-Za-z0-9_]*(\(.*\))?$/.test(exprTrim);
        if (!looksQuoted && !looksIdentifier)
          push('E-04', r, COL.EXPRESSION, 'warning', "Character values must be enclosed in single quotes (e.g. 'value').");
      }
      if (datatype === 'boolean' && !/(true|false|\.)/i.test(exprTrim))
        push('E-05', r, COL.EXPRESSION, 'warning', 'Boolean expressions normally use true, false, or "." (missing).');
      // The decision trace's names are fixed by its contract (decisionTrace, decisionTraceRow, …).
      const uppercaseVars = findUppercaseVariables(expr).filter((v) => !isTraceVariableName(v));
      if (uppercaseVars.length > 0)
        push('E-06', r, COL.EXPRESSION, 'info', `Variable name(s) in expressions should be lowercase: ${[...new Set(uppercaseVars)].join(', ')}.`);
    }
  }

  const exprTypeRaw = row[COL.EXPRESSION_TYPE].trim();
  if (!(EXPRESSION_TYPES as readonly string[]).includes(exprTypeRaw.toUpperCase()))
    push('C-16', r, COL.EXPRESSION_TYPE, 'error', 'Must be CONDITION, ACTION or ACTIONADVANCEDLIST.');
  else if (exprTypeRaw !== exprTypeRaw.toUpperCase())
    push('C-17', r, COL.EXPRESSION_TYPE, 'warning', `"${exprTypeRaw}" should be uppercase — Auto-fix can normalize it.`);

  if (!isPositiveInt(row[COL.EXPRESSION_ORDER]))
    push('C-18', r, COL.EXPRESSION_ORDER, 'error', 'Expression order must be a positive integer (starting at 1).');

  return issues;
};

/**
 * Run all client-side checks over the grid rows. Single pass + grouped passes.
 *
 * `groups` must be `groupRuleSets(rows)` for the SAME `rows` — the page passes
 * the grouping it already memoizes so it is not computed twice per edit.
 * Groups derived from different rows would silently misreport structural issues.
 */
export function validateRows(rows: string[][], groups: RuleSetGroup[] = groupRuleSets(rows)): CellIssue[] {
  const issues: CellIssue[] = [];
  const push = (ruleId: string, row: number, col: number | null, severity: IssueSeverity, message: string, key?: string) =>
    issues.push(makeIssue(ruleId, row, col, severity, message, key));

  // ---- Per-cell checks (cached per unchanged row array) ----
  rows.forEach((row, r) => {
    const cached = rowIssueCache.get(row);
    let rowIssues: CellIssue[];
    if (cached !== undefined && cached.row === r) {
      rowIssues = cached.issues;
    } else {
      rowIssues = validateRowCells(row, r);
      rowIssueCache.set(row, { row: r, issues: rowIssues });
    }
    for (const issue of rowIssues) issues.push(issue);
  });

  // ---- Structural checks per rule set ----
  for (const group of groups) {
    // Index rows by rule sequence number (valid seqs only — invalid ones already flagged)
    const rowsBySeq = new Map<number, number[]>();
    const rulesetIds = new Map<string, number>();
    group.rowIndexes.forEach((r) => {
      const seqRaw = rows[r][COL.RULE_SEQ_NO];
      if (isPositiveInt(seqRaw)) {
        const seq = parseInt(seqRaw, 10);
        const list = rowsBySeq.get(seq) ?? [];
        list.push(r);
        rowsBySeq.set(seq, list);
      }
      const id = rows[r][COL.RULESET_ID].trim();
      if (id !== '' && !rulesetIds.has(id)) rulesetIds.set(id, r);
    });

    if (rulesetIds.size > 1) {
      const first = group.rowIndexes[0];
      push('S-10', first, COL.RULESET_ID, 'error', `Conflicting ruleset_id values for rule set "${group.name}" — all rows of a rule set must share one id (or leave it blank).`, group.key);
    }

    const seqs = Array.from(rowsBySeq.keys()).sort((a, b) => a - b);
    if (seqs.length > 0) {
      // Contiguity from 1
      for (let expected = 1; expected <= seqs.length; expected++) {
        if (seqs[expected - 1] !== expected) {
          push('S-02', group.rowIndexes[0], COL.RULE_SEQ_NO, 'error', `Rule sequence numbers in "${group.name}" must be contiguous starting at 1 (found ${seqs.join(', ')}).`, group.key);
          break;
        }
      }

      // First rule must use IF
      const firstRuleRows = rowsBySeq.get(seqs[0]);
      if (seqs[0] === 1 && firstRuleRows) {
        const conditional = rows[firstRuleRows[0]][COL.CONDITIONAL].trim().toLowerCase();
        if ((CONDITIONALS as readonly string[]).includes(conditional) && conditional !== 'if') {
          push('S-01', firstRuleRows[0], COL.CONDITIONAL, 'error', `The first rule of rule set "${group.name}" must use the IF operator.`, group.key);
        }
      }
    }

    const nameFirstSeq = new Map<string, number>();
    for (const [seq, ruleRows] of rowsBySeq) {
      // One rule name per sequence number
      const names = new Set(ruleRows.map((r) => rows[r][COL.RULE_NM].trim().toLowerCase()).filter((n) => n !== ''));
      if (names.size > 1) {
        push('S-04', ruleRows[0], COL.RULE_NM, 'error', `Sequence ${seq} in "${group.name}" is used by more than one rule name.`, group.key);
      }

      // Consistent conditional within the rule
      const conditionals = new Set(
        ruleRows.map((r) => rows[r][COL.CONDITIONAL].trim().toLowerCase()).filter((c) => (CONDITIONALS as readonly string[]).includes(c))
      );
      if (conditionals.size > 1) {
        push('S-03', ruleRows[0], COL.CONDITIONAL, 'error', `Rows of rule sequence ${seq} in "${group.name}" have conflicting conditional values.`, group.key);
      }

      // ELSE rules cannot have conditions
      if (conditionals.size === 1 && conditionals.has('else')) {
        const conditionRow = ruleRows.find((r) => rows[r][COL.EXPRESSION_TYPE].trim().toUpperCase() === 'CONDITION');
        if (conditionRow !== undefined) {
          push('S-05', conditionRow, COL.EXPRESSION_TYPE, 'error', 'An else rule has no conditions: make it elseif to keep its conditions, or remove them.', group.key);
        }
      }

      // expression_order contiguity per expression type
      for (const exprType of EXPRESSION_TYPES) {
        const orders = ruleRows
          .filter((r) => rows[r][COL.EXPRESSION_TYPE].trim().toUpperCase() === exprType && isPositiveInt(rows[r][COL.EXPRESSION_ORDER]))
          .map((r) => parseInt(rows[r][COL.EXPRESSION_ORDER], 10))
          .sort((a, b) => a - b);
        for (let expected = 1; expected <= orders.length; expected++) {
          if (orders[expected - 1] !== expected) {
            push('S-06', ruleRows[0], COL.EXPRESSION_ORDER, 'error', `${exprType} expression order for rule sequence ${seq} in "${group.name}" must be contiguous starting at 1 (found ${orders.join(', ')}).`, group.key);
            break;
          }
        }
      }

      // Rule with no actions (legitimate for filtering rule sets — warn only)
      const hasAction = ruleRows.some((r) => ACTION_TYPES.has(rows[r][COL.EXPRESSION_TYPE].trim().toUpperCase()));
      if (!hasAction) {
        push('S-09', ruleRows[0], COL.RULE_NM, 'warning', `Rule sequence ${seq} in "${group.name}" has no ACTION rows.`, group.key);
      }

      // Same rule name at multiple sequence numbers
      const ruleName = rows[ruleRows[0]][COL.RULE_NM].trim().toLowerCase();
      if (ruleName !== '') {
        const firstSeq = nameFirstSeq.get(ruleName);
        if (firstSeq === undefined) nameFirstSeq.set(ruleName, seq);
        else {
          push('S-07', ruleRows[0], COL.RULE_NM, 'warning', `Rule name "${rows[ruleRows[0]][COL.RULE_NM].trim()}" appears at sequence ${firstSeq} and ${seq} in "${group.name}".`, group.key);
        }
      }

      // Consistent rule_id within the rule
      const ruleIds = new Set(ruleRows.map((r) => rows[r][COL.RULE_ID].trim()).filter((id) => id !== ''));
      if (ruleIds.size > 1) {
        push('S-11', ruleRows[0], COL.RULE_ID, 'error', `Conflicting rule_id values within rule sequence ${seq} of "${group.name}".`, group.key);
      }
    }
  }

  // Same rule set name under multiple folder paths
  const nameToGroups = new Map<string, RuleSetGroup[]>();
  for (const group of groups) {
    const name = group.name.toLowerCase();
    if (name === '') continue;
    const list = nameToGroups.get(name) ?? [];
    list.push(group);
    nameToGroups.set(name, list);
  }
  for (const list of nameToGroups.values()) {
    if (list.length > 1) {
      for (const group of list) {
        push('S-08', group.rowIndexes[0], COL.RULESET_NM, 'warning', `Rule set "${group.name}" appears under ${list.length} different folder paths — the import macro treats this as a duplicate-name conflict.`, group.key);
      }
    }
  }

  // Same ruleset_id shared by different rule sets
  const idToGroupKeys = new Map<string, Set<string>>();
  rows.forEach((row) => {
    const id = row[COL.RULESET_ID].trim();
    if (id === '') return;
    const key = ruleSetKey(row[COL.FOLDER_PATH], row[COL.RULESET_NM]);
    const set = idToGroupKeys.get(id) ?? new Set<string>();
    set.add(key);
    idToGroupKeys.set(id, set);
  });
  for (const [id, keys] of idToGroupKeys) {
    if (keys.size > 1) {
      for (const group of groups) {
        if (keys.has(group.key)) {
          push('S-10', group.rowIndexes[0], COL.RULESET_ID, 'error', `ruleset_id ${id} is used by ${keys.size} different rule sets.`, group.key);
        }
      }
    }
  }

  // ---- One datatype per term, within a rule set ----
  // Scoped per rule set, not per file: each rule set has its own signature, so the
  // same term name may legitimately have different types in different rule sets.
  const termTypes = new Map<string, Map<string, number>>(); // "setKey\u0000term" → datatype → first row
  rows.forEach((row, r) => {
    const term = row[COL.LHS_TERM].trim().toLowerCase();
    const datatype = row[COL.DATATYPE].trim().toLowerCase();
    if (term === '' || !(DATATYPES as readonly string[]).includes(datatype)) return;
    const key = `${ruleSetKey(row[COL.FOLDER_PATH], row[COL.RULESET_NM])}\u0000${term}`;
    const types = termTypes.get(key) ?? new Map<string, number>();
    if (!types.has(datatype)) types.set(datatype, r);
    termTypes.set(key, types);
  });
  for (const [key, types] of termTypes) {
    if (types.size > 1) {
      const term = key.slice(key.indexOf('\u0000') + 1);
      const entries = Array.from(types.entries());
      const typeList = entries.map(([t]) => t).join(' vs ');
      for (const [, firstRow] of entries) {
        push('X-01', firstRow, COL.DATATYPE, 'error', `Term "${term}" is used with conflicting data types (${typeList}) in this rule set — a term has one type per rule set.`);
      }
    }
  }

  return issues;
}

/**
 * Normalize fixable formatting: lowercase conditionals, uppercase expression
 * types and flags, canonical datatype casing, and whitespace padding in
 * name/enum/number columns. Expressions and descriptions are never touched.
 * An else rule without conditions becomes elseif, which the import accepts
 * and SAS Intelligent Decisioning runs as else; an else rule with
 * conditions is left for the user (S-05).
 */
export function autoFixNormalizable(rows: string[][]): { rows: string[][]; fixed: number } {
  let fixed = 0;
  const ruleKey = (row: string[]) => `${ruleSetKey(row[COL.FOLDER_PATH], row[COL.RULESET_NM])}\u0000${row[COL.RULE_SEQ_NO].trim()}`;
  const withConditions = new Set(
    rows.filter((row) => row[COL.EXPRESSION_TYPE].trim().toUpperCase() === 'CONDITION').map(ruleKey),
  );
  const TRIM_COLS = [
    COL.RULESET_ID, COL.RULESET_NM, COL.FOLDER_PATH, COL.RULE_ID, COL.RULE_NM,
    COL.RULE_SEQ_NO, COL.CONDITIONAL, COL.RECORD_RULE_FIRED_FLAG, COL.DATATYPE,
    COL.LHS_TERM, COL.EXPRESSION_TYPE, COL.EXPRESSION_ORDER,
  ] as number[];

  const next = rows.map((row) => {
    let changed = false;
    const newRow = row.map((cell, col) => {
      let value = cell;
      if (TRIM_COLS.includes(col)) value = value.trim();
      if (col === COL.CONDITIONAL && (CONDITIONALS as readonly string[]).includes(value.toLowerCase())) {
        value = value.toLowerCase();
        if (value === 'else' && !withConditions.has(ruleKey(row))) value = 'elseif';
      } else if (col === COL.EXPRESSION_TYPE && (EXPRESSION_TYPES as readonly string[]).includes(value.toUpperCase())) {
        value = value.toUpperCase();
      } else if (col === COL.RECORD_RULE_FIRED_FLAG && (FLAG_VALUES as readonly string[]).includes(value.toUpperCase())) {
        value = value.toUpperCase();
      } else if (col === COL.DATATYPE) {
        const idx = (DATATYPES as readonly string[]).indexOf(value.toLowerCase());
        if (idx >= 0) value = DATATYPE_DISPLAY[idx];
      }
      if (value !== cell) changed = true;
      return value;
    });
    if (changed) fixed++;
    return changed ? newRow : row;
  });

  return { rows: fixed > 0 ? next : rows, fixed };
}
