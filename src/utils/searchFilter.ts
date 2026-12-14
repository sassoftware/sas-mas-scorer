// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Name searches for the SAS Viya filter language, without regard to case
 * where the service allows it. contains() is case-sensitive in MAS and Job
 * Execution, and neither accepts lowCase() or upCase() (checked on
 * 6 December 2026), so a search asks for the text as typed and in the
 * common spellings. A MAS module ID is always the lower-case name, so for
 * modules the ID match finds a name in any case.
 */

const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** The text as typed, in lower case, in upper case, and with each word capitalised; without repeats. */
export function caseSpellings(term: string): string[] {
  const t = term.trim();
  const capitalised = t.toLowerCase().replace(/(^|[\s_\-.])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
  return [...new Set([t, t.toLowerCase(), t.toUpperCase(), capitalised])];
}

const anyOf = (clauses: string[]): string => (clauses.length === 1 ? clauses[0] : `or(${clauses.join(',')})`);

/** A filter for a name containing the text, in the common spellings; '' for no text. */
export function nameContains(term: string, field = 'name'): string {
  if (!term.trim()) return '';
  return anyOf(caseSpellings(term).map((s) => `contains(${field},${quote(s)})`));
}

/**
 * A filter for MAS modules whose name contains the text in any case: the
 * lower-case ID (with spaces as typed and as underscores), and the name as typed.
 */
export function moduleNameContains(term: string): string {
  const t = term.trim();
  if (!t) return '';
  const lower = t.toLowerCase();
  const ids = [...new Set([lower, lower.replace(/\s+/g, '_')])].map((s) => `contains(id,${quote(s)})`);
  return anyOf([`contains(name,${quote(t)})`, ...ids]);
}
