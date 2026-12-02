// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Checks the finished SAS Job Execution build (dist-jobdef/) on its own,
// independent of the Vite plugins that made it: one HTML file, with no `{{`
// (Job Execution's Go template would read it as an action), everything inline
// and encoded behind the one boot-loader script, and nothing it loads from a
// separate file. `npm run build:jobdef` runs it after the build.
//
// Usage: node build-scripts/check-jobdef.mjs [dir]

import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(process.argv[2] ?? 'dist-jobdef');

if (!fs.existsSync(DIR) || !fs.statSync(DIR).isDirectory()) {
  console.error(`check-jobdef: ${DIR} is not a directory; run the build first.`);
  process.exit(1);
}

const files = fs.readdirSync(DIR, { recursive: true }).filter((f) => fs.statSync(path.join(DIR, f)).isFile());
const problems = [];
const html = files.filter((f) => f.endsWith('.html'));

if (html.length !== 1) problems.push(`expected one HTML file, found ${html.length}`);
for (const f of files.filter((f) => !f.endsWith('.html'))) {
  problems.push(`${f}: a separate file, which the job definition's form cannot carry`);
}

for (const f of html) {
  const text = fs.readFileSync(path.join(DIR, f), 'utf8');
  const count = (re) => (text.match(re) ?? []).length;

  const braces = count(/\{\{/g);
  if (braces) problems.push(`${f}: ${braces} "{{", which SAS Job Execution's Go template would treat as an action`);

  const scripts = count(/<script\b/gi);
  if (scripts !== 1) problems.push(`${f}: ${scripts} <script> elements, expected only the boot loader`);

  const styles = count(/<style\b/gi);
  if (styles) problems.push(`${f}: ${styles} <style> elements left unencoded`);

  const refs = text.match(/<(script|link)\b[^>]*\b(src|href)\s*=/gi) ?? [];
  if (refs.length) problems.push(`${f}: loads ${refs.length} separate file(s): ${refs.join(' ')}`);

  if (!problems.length) console.log(`check-jobdef: ${f} OK (${text.length.toLocaleString('en')} characters)`);
}

if (problems.length) {
  for (const p of problems) console.error(`check-jobdef: ${p}`);
  process.exit(1);
}
