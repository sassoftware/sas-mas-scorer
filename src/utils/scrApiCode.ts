// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// "View API Call" for SAS Container Runtime (and SAS Python Runtime)
// endpoints: Python, JavaScript and SAS code that scores the endpoint the way
// the app does. The MAS examples (ScorePanel) are the model; the differences
// come from the endpoint:
// - POST {scoreUrl} with {"data": {name: value}} → {"metadata", "data"}.
// - No authentication: SCR has none of its own (an ingress in front of it may).
// - A container in batch mode takes only {"data": [[rowId, {"data": {…}}], …]}
//   and fails the whole request when one row is wrong.

import type { ScrEndpointInfo, ScrVariable } from '../api/scr';

export type ScrApiCodeMode = 'single' | 'many';

export interface ScrApiCode {
  pythonCode: string;
  javascriptCode: string;
  sasCode: string;
}

/** The labels of the two modes, which depend on the container's mode. */
export function scrApiModeLabels(info: ScrEndpointInfo): Record<ScrApiCodeMode, string> {
  return info.mode === 'batch'
    ? { single: 'One batch', many: 'Batches from a CSV file' }
    : { single: 'Single Row', many: 'Parallel' };
}

const isNumber = (v: ScrVariable) => v.type === 'number';
const sampleValue = (v: ScrVariable): number | string => (isNumber(v) ? 0 : '');
const jsString = (s: string) => JSON.stringify(s);
const sasQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** Python dict literal with 4-space indentation from `indent`. */
const pyDict = (entries: [string, string][], indent: string) =>
  entries.length === 0
    ? '{}'
    : `{\n${entries.map(([k, v]) => `${indent}    ${jsString(k)}: ${v}`).join(',\n')}\n${indent}}`;
const jsObject = (entries: [string, string][], indent: string) =>
  entries.length === 0
    ? '{}'
    : `{\n${entries.map(([k, v]) => `${indent}  ${jsString(k)}: ${v}`).join(',\n')}\n${indent}}`;
const pyLiteral = (v: number | string) => (typeof v === 'number' ? String(v) : jsString(v));

export function generateScrApiCode(info: ScrEndpointInfo, mode: ScrApiCodeMode): ScrApiCode {
  const url = info.scoreUrl;
  const batch = info.mode === 'batch';
  const inputs = info.inputs;
  const inputNames = inputs.map((v) => v.name).join(', ') || '(none)';
  const requiredNote = info.inputsRequired
    ? 'This image requires every input in every request.'
    : 'Inputs left out are scored as missing.';

  // ---------------------------------------------------------------- single
  if (mode === 'single') {
    const sample: [string, string][] = inputs.map((v) => [v.name, pyLiteral(sampleValue(v))]);
    const jsSample: [string, string][] = inputs.map((v) => [v.name, pyLiteral(sampleValue(v))]);

    const pythonCode = `import requests

# Score URL (SAS Container Runtime has no authentication of its own)
url = ${jsString(url)}

# Request headers
headers = {
    "Content-Type": "application/json",
    "Accept": "application/json"
}

# Request body: ${batch ? 'this container runs in batch mode, so even one record goes in a batch of numbered rows' : 'one record, input name -> value'}
# ${requiredNote}
${batch
    ? `record = ${pyDict(sample, '')}
payload = {"data": [[1, {"data": record}]]}`
    : `payload = {
    "data": ${pyDict(sample, '    ')}
}`}

# Make the request
response = requests.post(url, json=payload, headers=headers)

# Parse response
if response.status_code == 200:
    result = response.json()
${batch
    ? `    for row_id, row in result.get("data", []):
        print(f"Row {row_id}:", row.get("data", {}))`
    : '    print("Outputs:", result.get("data", {}))'}
else:
    print(f"Error: {response.status_code}")
    print(response.text)`;

    const javascriptCode = `// Score URL (SAS Container Runtime has no authentication of its own)
const url = ${jsString(url)};

// Request body: ${batch ? 'this container runs in batch mode, so even one record goes in a batch of numbered rows' : 'one record, input name -> value'}
// ${requiredNote}
${batch
    ? `const record = ${jsObject(jsSample, '')};
const payload = { data: [[1, { data: record }]] };`
    : `const payload = {
  data: ${jsObject(jsSample, '  ')}
};`}

// Make the request
fetch(url, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Accept": "application/json"
  },
  body: JSON.stringify(payload)
})
  .then(async response => {
    if (!response.ok) {
      throw new Error(\`HTTP error! status: \${response.status}: \${await response.text()}\`);
    }
    return response.json();
  })
  .then(result => {
${batch
    ? `    for (const [rowId, row] of result.data) {
      console.log(\`Row \${rowId}:\`, row.data);
    }`
    : '    console.log("Outputs:", result.data);'}
  })
  .catch(error => {
    console.error("Error:", error);
  });`;

    const procJsonValues = inputs.map((v) => {
      const value = sampleValue(v);
      return `${batch ? '                        ' : '            '}write values ${sasQuote(v.name)} ${typeof value === 'number' ? value : sasQuote(value)};`;
    }).join('\n');

    const sasCode = batch
      ? `* Score URL (SAS Container Runtime has no authentication of its own);
%let scrEndpoint = ${url};

* Creating the row to be scored: this container runs in batch mode,
  so even one record goes in a batch of numbered rows;
filename scrIn temp;

proc json out=scrIn pretty;
    write open object;
        write values 'data';
        write open array;
            write open array;
                write values 1;
                write open object;
                    write values 'data';
                    write open object;
${procJsonValues}
                    write close;
                write close;
            write close;
        write close;
    write close;
quit;

* Capture the output;
filename scrOut temp;

proc http url = "&scrEndpoint."
    method = 'Post'
    in = scrIn
    out = scrOut
    ct = 'application/json';
    headers 'Accept'='application/json';
run;

%if &SYS_PROCHTTP_STATUS_CODE. NE 200 %then %do;
    %put ERROR: The batch could not be scored. The endpoint responded with &SYS_PROCHTTP_STATUS_CODE.: &SYS_PROCHTTP_STATUS_PHRASE.;
%end;

${SAS_BATCH_RESULTS('Output from scoring &scrEndpoint.')}`
      : `* Score URL (SAS Container Runtime has no authentication of its own);
%let scrEndpoint = ${url};

* Creating the row to be scored;
filename scrIn temp;

proc json out=scrIn pretty;
    write open object;
        write values 'data';
        write open object;
${procJsonValues}
        write close;
    write close;
quit;

* Capture the output;
filename scrOut temp;

proc http url = "&scrEndpoint."
    method = 'Post'
    in = scrIn
    out = scrOut
    ct = 'application/json';
    headers 'Accept'='application/json';
run;

%if &SYS_PROCHTTP_STATUS_CODE. NE 200 %then %do;
    %put ERROR: The row could not be scored. The endpoint responded with &SYS_PROCHTTP_STATUS_CODE.: &SYS_PROCHTTP_STATUS_PHRASE.;
%end;

libname scrOut json;

title "Output from scoring &scrEndpoint.";
proc print data=scrOut.data(drop=ordinal_root ordinal_data);
quit;
title;`;

    return { pythonCode, javascriptCode, sasCode };
  }

  // ------------------------------------------------------------------ many
  const pyRecord: [string, string][] = inputs.map((v) => [v.name, isNumber(v) ? `number(row[${jsString(v.name)}])` : `row[${jsString(v.name)}]`]);
  const jsRecord: [string, string][] = inputs.map((v) => [v.name, isNumber(v) ? `toNumber(row[${jsString(v.name)}])` : `row[${jsString(v.name)}]`]);

  const pythonCode = batch
    ? `import requests
import csv
from concurrent.futures import ThreadPoolExecutor

# Score URL (SAS Container Runtime has no authentication of its own)
url = ${jsString(url)}

# Request headers
headers = {
    "Content-Type": "application/json",
    "Accept": "application/json"
}

# This container runs in batch mode: rows go in batches of numbered rows.
# One wrong row fails its whole batch, so keep batches modest.
batch_size = 100
n_threads = 4

def number(value):
    """CSV text to a number; an empty cell is sent as missing."""
    return float(value) if value not in ("", None) else None

# Read input data from CSV
# Expected columns: ${inputNames}
with open("input_data.csv", "r", newline="") as f:
    input_rows = list(csv.DictReader(f))

batches = [input_rows[i:i + batch_size] for i in range(0, len(input_rows), batch_size)]
print(f"Scoring {len(input_rows)} rows in {len(batches)} batches...")

def score_batch(first_row, rows):
    """Score one batch; row ids are the rows' positions in the file."""
    payload = {"data": [
        [first_row + i, {"data": ${pyDict(pyRecord, '            ')}}]
        for i, row in enumerate(rows)
    ]}
    response = requests.post(url, json=payload, headers=headers)
    if response.status_code == 200:
        return [{"row": row_id, "status": "success", **row.get("data", {})}
                for row_id, row in response.json().get("data", [])]
    return [{"row": first_row + i, "status": "error", "error": response.text}
            for i in range(len(rows))]

results = []
with ThreadPoolExecutor(max_workers=n_threads) as executor:
    futures = [executor.submit(score_batch, b * batch_size + 1, rows) for b, rows in enumerate(batches)]
    for future in futures:
        results.extend(future.result())

results.sort(key=lambda r: r["row"])
print(f"Done. {sum(1 for r in results if r['status'] == 'success')}/{len(results)} succeeded.")

# Write results to CSV
if results:
    fieldnames = list(dict.fromkeys(k for r in results for k in r))
    with open("output_results.csv", "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, restval="")
        writer.writeheader()
        writer.writerows(results)
    print("Results saved to output_results.csv")`
    : `import requests
import csv
from concurrent.futures import ThreadPoolExecutor, as_completed

# Score URL (SAS Container Runtime has no authentication of its own)
url = ${jsString(url)}

# Request headers
headers = {
    "Content-Type": "application/json",
    "Accept": "application/json"
}

# Number of parallel threads
n_threads = 4

def number(value):
    """CSV text to a number; an empty cell is sent as missing."""
    return float(value) if value not in ("", None) else None

# Read input data from CSV
# Expected columns: ${inputNames}
# ${requiredNote}
with open("input_data.csv", "r", newline="") as f:
    input_rows = list(csv.DictReader(f))

print(f"Scoring {len(input_rows)} rows with {n_threads} parallel threads...")

def score_row(index, row):
    """Score a single row and return the result."""
    payload = {
        "data": ${pyDict(pyRecord, '        ')}
    }

    response = requests.post(url, json=payload, headers=headers)

    if response.status_code == 200:
        outputs = response.json().get("data", {})
        return {"row": index + 1, "status": "success", **outputs}
    else:
        return {"row": index + 1, "status": "error", "error": response.text}

# Execute in parallel using ThreadPoolExecutor
results = [None] * len(input_rows)
completed = 0

with ThreadPoolExecutor(max_workers=n_threads) as executor:
    futures = {
        executor.submit(score_row, i, row): i
        for i, row in enumerate(input_rows)
    }

    for future in as_completed(futures):
        idx = futures[future]
        results[idx] = future.result()
        completed += 1
        if completed % 10 == 0:
            print(f"  Completed {completed}/{len(input_rows)}")

print(f"Done. {sum(1 for r in results if r['status'] == 'success')}/{len(results)} succeeded.")

# Write results to CSV
if results:
    fieldnames = list(dict.fromkeys(k for r in results for k in r))
    with open("output_results.csv", "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, restval="")
        writer.writeheader()
        writer.writerows(results)
    print("Results saved to output_results.csv")`;

  const javascriptCode = batch
    ? `import { readFileSync, writeFileSync } from "fs";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";

// Score URL (SAS Container Runtime has no authentication of its own)
const url = ${jsString(url)};

// Request headers
const headers = {
  "Content-Type": "application/json",
  "Accept": "application/json"
};

// This container runs in batch mode: rows go in batches of numbered rows.
// One wrong row fails its whole batch, so keep batches modest.
const batchSize = 100;
const nThreads = 4;

// CSV text to a number; an empty cell is sent as missing.
const toNumber = value => (value === "" || value === undefined ? null : Number(value));

// Read input data from CSV
// Expected columns: ${inputNames}
const inputRows = parse(readFileSync("input_data.csv", "utf-8"), { columns: true, skip_empty_lines: true });
const batches = [];
for (let i = 0; i < inputRows.length; i += batchSize) batches.push(inputRows.slice(i, i + batchSize));

console.log(\`Scoring \${inputRows.length} rows in \${batches.length} batches...\`);

async function scoreBatch(firstRow, rows) {
  const payload = {
    data: rows.map((row, i) => [firstRow + i, { data: ${jsObject(jsRecord, '      ')} }])
  };
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
  if (response.ok) {
    const result = await response.json();
    return result.data.map(([rowId, row]) => ({ row: rowId, status: "success", ...row.data }));
  }
  const error = await response.text();
  return rows.map((_, i) => ({ row: firstRow + i, status: "error", error }));
}

// Batches in parallel, with a concurrency limit
const results = [];
let next = 0;
async function worker() {
  while (next < batches.length) {
    const b = next++;
    results.push(...(await scoreBatch(b * batchSize + 1, batches[b])));
  }
}
await Promise.all(Array.from({ length: Math.min(nThreads, batches.length) }, () => worker()));
results.sort((a, b) => a.row - b.row);

console.log(\`Done. \${results.filter(r => r.status === "success").length}/\${results.length} succeeded.\`);

// Write results to CSV
const columns = [...new Set(results.flatMap(r => Object.keys(r)))];
writeFileSync("output_results.csv", stringify(results, { header: true, columns }));
console.log("Results saved to output_results.csv");`
    : `import { readFileSync, writeFileSync } from "fs";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";

// Score URL (SAS Container Runtime has no authentication of its own)
const url = ${jsString(url)};

// Request headers
const headers = {
  "Content-Type": "application/json",
  "Accept": "application/json"
};

// Number of parallel requests
const nThreads = 4;

// CSV text to a number; an empty cell is sent as missing.
const toNumber = value => (value === "" || value === undefined ? null : Number(value));

// Read input data from CSV
// Expected columns: ${inputNames}
// ${requiredNote}
const inputRows = parse(readFileSync("input_data.csv", "utf-8"), { columns: true, skip_empty_lines: true });

console.log(\`Scoring \${inputRows.length} rows with \${nThreads} parallel workers...\`);

async function scoreRow(index, row) {
  const payload = {
    data: ${jsObject(jsRecord, '    ')}
  };

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  if (response.ok) {
    const result = await response.json();
    return { row: index + 1, status: "success", ...result.data };
  } else {
    return { row: index + 1, status: "error", error: await response.text() };
  }
}

// Parallel execution with concurrency limit
const results = new Array(inputRows.length);
let nextIndex = 0;
let completed = 0;

async function worker() {
  while (nextIndex < inputRows.length) {
    const i = nextIndex++;
    results[i] = await scoreRow(i, inputRows[i]);
    completed++;
    if (completed % 10 === 0) console.log(\`  Completed \${completed}/\${inputRows.length}\`);
  }
}

await Promise.all(Array.from({ length: Math.min(nThreads, inputRows.length) }, () => worker()));

console.log(\`Done. \${results.filter(r => r.status === "success").length}/\${results.length} succeeded.\`);

// Write results to CSV
const columns = [...new Set(results.flatMap(r => Object.keys(r)))];
writeFileSync("output_results.csv", stringify(results, { header: true, columns }));
console.log("Results saved to output_results.csv");`;

  const sasCode = batch ? sasBatchMany(info) : sasParallel(info);
  return { pythonCode, javascriptCode, sasCode };
}

// SAS names for the generated columns: inputs keep their name; outputs get
// out_ so an output with an input's name stays apart.
const sasName = (name: string) => name.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 32);
const outName = (name: string) => `out_${sasName(name)}`.slice(0, 32);

/** A single-record container: rows from a SAS table, scored in parallel with PROC DS2 threads. */
function sasParallel(info: ScrEndpointInfo): string {
  const inputs = info.inputs;
  const outputs = info.outputs;
  const inDecl = (ind: string) => inputs.map((v) => (isNumber(v)
    ? `${ind}dcl double ${sasName(v.name)};`
    : `${ind}dcl varchar(${Math.min(v.length ?? 200, 32767)}) ${sasName(v.name)};`)).join('\n');
  const outDecl = (ind: string) => outputs.map((v) => (isNumber(v)
    ? `${ind}dcl double ${outName(v.name)};`
    : `${ind}dcl varchar(${Math.min(Math.max(v.length ?? 2000, 1), 32767)}) ${outName(v.name)};`)).join('\n');
  const sampleData = inputs.map((v) => (isNumber(v)
    ? `        ${sasName(v.name)} = i;`
    : `        ${sasName(v.name)} = cats('value_', i);`)).join('\n');
  const threadAssign = inputs.map((v) => (isNumber(v)
    ? `                ${sasName(v.name)} = i;`
    : `                ${sasName(v.name)} = cats('value_', i);`)).join('\n');
  // Numbers missing in SAS are sent as JSON null; strings are escaped for JSON.
  const jsonBuild = inputs.map((v, i) => {
    const comma = i > 0 ? ',' : '';
    return isNumber(v)
      ? `                if missing(${sasName(v.name)}) then jsonPayload = cats(jsonPayload, '${comma}"${v.name}":null');
                else jsonPayload = cats(jsonPayload, '${comma}"${v.name}":', strip(put(${sasName(v.name)}, best32.)));`
      : `                jsonPayload = cats(jsonPayload, '${comma}"${v.name}":"', tranwrd(tranwrd(strip(${sasName(v.name)}), '\\', '\\\\'), '"', '\\"'), '"');`;
  }).join('\n');
  const parse = outputs.map((v, i) => {
    const prefix = i === 0 ? 'if' : 'else if';
    return isNumber(v)
      ? `                                    ${prefix} upcase(inName) = '${v.name.toUpperCase()}' then ${outName(v.name)} = inputn(strip(token), 'best32.');`
      : `                                    ${prefix} upcase(inName) = '${v.name.toUpperCase()}' then ${outName(v.name)} = strip(token);`;
  }).join('\n');

  return `* Score URL (SAS Container Runtime has no authentication of its own);
%let scrEndpoint = ${info.scoreUrl};

* Number of parallel threads;
%let n_threads = 4;

/*------------------------------------------------------------*/
/* Sample input data - replace with your own dataset          */
/*------------------------------------------------------------*/
data work.input_data;
    do i = 1 to 20;
${sampleData}
        output;
    end;
    drop i;
run;

/* Count rows for the thread loop */
data _null_;
    set work.input_data nobs=n;
    call symputx('n_rows', n);
    stop;
run;

/*------------------------------------------------------------*/
/* Proc DS2: Parallel HTTP POST requests in Compute           */
/*                                                            */
/* NOTE: DS2 threads cannot read SAS work tables directly     */
/* when using nolibs + BASE driver. Instead, threads self-    */
/* assign rows via round-robin and compute input values.      */
/* Modify the input assignments below for your use case.      */
/*------------------------------------------------------------*/
proc ds2 nolibs
    conn="(driver=base; catalog=work;
           schema=(name=work; primarypath={%sysfunc(pathname(work))}))";

    thread work.score_thread / overwrite=yes;

        /* Input columns (echoed to output for traceability) */
${inDecl('        ')}

        /* Output columns */
${outDecl('        ')}
        dcl double http_status;
        dcl double thread_id;
        dcl double row_id;

        /* Package declarations */
        dcl package http h();
        dcl package json j();

        /* Temp variables */
        dcl varchar(65000) response;
        dcl varchar(65000) jsonPayload;
        dcl int rc prc tokenType parseFlags;
        dcl nvarchar(32000) token;
        dcl varchar(2048) url;
        dcl varchar(256) inName;
        dcl int i inData depth;

        drop response jsonPayload rc prc tokenType parseFlags token url inName i inData depth;

        method run();

            thread_id = _threadid_;
            url = %str(%')&scrEndpoint.%str(%');

            /* Round-robin: this thread takes every &n_threads-th row */
            do i = _threadid_ to &n_rows by &n_threads;

                row_id = i;

                /*----------------------------------------------------*/
                /* Set input values for this row.                      */
                /* Replace these with your own per-row logic.          */
                /*----------------------------------------------------*/
${threadAssign}

                /* Build the request body: {"data":{name:value,...}} */
                jsonPayload = '{"data":{';
${jsonBuild}
                jsonPayload = cats(jsonPayload, '}}');

                /* Make the POST request (no SAS token: SCR has no authentication).
                   Plain application/json: SAS Python Runtime answers 400 to a
                   charset parameter. DS2 then notes that it defaults to UTF-8. */
                h.createPostMethod(url);
                h.setRequestContentType('application/json');
                h.addRequestHeader('Accept', 'application/json');
                h.setRequestBodyAsString(jsonPayload);
                h.executeMethod();
                http_status = h.getStatusCode();
                h.getResponseBodyAsString(response, rc);

                if rc ne 0 then do;
                    put 'ERROR: getResponseBodyAsString failed for row ' i ' rc=' rc;
                end;
                else do;
                    /* Parse {"metadata":{...},"data":{name:value,...}} */
                    prc = j.createParser(response);
                    if prc ne 0 then
                        put 'ERROR: createParser failed for row ' i ' prc=' prc;
                    else do;
                        inData = 0;
                        depth = 0;
                        rc = 0;

                        /* Token types: 64 {  128 }  16 [  32 ]  256 string  512 number  1024 null;
                           parseFlags bit 1 marks an object key. The outputs are the keys
                           of the top-level "data" object. */
                        do while (rc = 0);
                            j.getNextToken(rc, token, tokenType, parseFlags);
                            if rc ne 0 then leave;

                            if tokenType = 64 or tokenType = 16 then depth = depth + 1;
                            else if tokenType = 128 or tokenType = 32 then do;
                                depth = depth - 1;
                                if inData and depth < 2 then inData = 0;
                            end;
                            else if band(parseFlags, 1) and depth = 1 and token = 'data' then inData = 1;
                            else if band(parseFlags, 1) and inData and depth = 2 then do;
                                inName = strip(token);
                                j.getNextToken(rc, token, tokenType, parseFlags);
                                if rc ne 0 then leave;
                                if tokenType = 64 or tokenType = 16 then depth = depth + 1;
                                else if tokenType ne 1024 then do;
${parse || '                                    /* The signature lists no outputs */'}
                                end;
                            end;
                        end;

                        j.destroyParser();
                    end;
                end;

                output;

            end; /* do i */

        end; /* method run */

    endthread;
    run;

    data work.scored_results (overwrite=yes);

${inDecl('        ')}
${outDecl('        ')}
        dcl double http_status;
        dcl double thread_id;
        dcl double row_id;

        dcl thread work.score_thread t;

        method run();
            set from t threads=&n_threads;
            output;
        end;

    enddata;
    run;

quit;

/* Sort and display results */
proc sort data=work.scored_results;
    by row_id;
run;

title "Parallel Scoring Results for &scrEndpoint. (&n_threads threads)";
proc print data=work.scored_results noobs;
quit;
title;`;
}

/** A batch-mode container: all rows of a SAS table in one request, read back with the JSON engine. */
function sasBatchMany(info: ScrEndpointInfo): string {
  const inputs = info.inputs;
  const sampleData = inputs.map((v) => (isNumber(v)
    ? `        ${sasName(v.name)} = i;`
    : `        ${sasName(v.name)} = cats('value_', i);`)).join('\n');
  const lengths = inputs.filter((v) => !isNumber(v)).map((v) => `${sasName(v.name)} $${Math.min(v.length ?? 200, 32767)}`).join(' ');
  // One JSON object per row; missing numbers as null, strings escaped. Each
  // value goes through _json, so it is written without padding (list output
  // adds one blank, which +(-1) takes back).
  const putPairs = inputs.map((v, i) => {
    const comma = i > 0 ? ',' : '';
    return isNumber(v)
      ? `    if missing(${sasName(v.name)}) then put '${comma}"${v.name}":null' @;
    else do;
        _json = strip(put(${sasName(v.name)}, best32.));
        put '${comma}"${v.name}":' _json +(-1) @;
    end;`
      : `    _json = tranwrd(tranwrd(strip(${sasName(v.name)}), '\\', '\\\\'), '"', '\\"');
    put '${comma}"${v.name}":"' _json +(-1) '"' @;`;
  }).join('\n');

  return `* Score URL (SAS Container Runtime has no authentication of its own);
%let scrEndpoint = ${info.scoreUrl};

/*------------------------------------------------------------*/
/* Sample input data - replace with your own dataset          */
/*------------------------------------------------------------*/
data work.input_data;
${lengths ? `    length ${lengths};\n` : ''}    do i = 1 to 20;
${sampleData}
        output;
    end;
    drop i;
run;

/*------------------------------------------------------------*/
/* This container runs in batch mode: every row goes in one   */
/* request as a numbered row. One wrong row fails the whole   */
/* request, so check the data first.                          */
/*------------------------------------------------------------*/
filename scrIn temp;

data _null_;
    file scrIn lrecl=1000000;
    set work.input_data end=last;
    length _json $32767;
    if _n_ = 1 then put '{"data":[' @;
    else put ',' @;
    _json = strip(put(_n_, best32.));
    put '[' _json +(-1) ',{"data":{' @;
${putPairs}
    put '}}]' @;
    if last then put ']}';
run;

* Capture the output;
filename scrOut temp;

proc http url = "&scrEndpoint."
    method = 'Post'
    in = scrIn
    out = scrOut
    ct = 'application/json';
    headers 'Accept'='application/json';
run;

%if &SYS_PROCHTTP_STATUS_CODE. NE 200 %then %do;
    %put ERROR: The batch could not be scored. The endpoint responded with &SYS_PROCHTTP_STATUS_CODE.: &SYS_PROCHTTP_STATUS_PHRASE.;
%end;

${SAS_BATCH_RESULTS('Batch Scoring Results for &scrEndpoint.')}`;
}

/**
 * Reading a batch response with the JSON engine: each [rowId, {data}] pair
 * becomes a row id in DATA (element1) followed by the outputs in DATA_DATA,
 * one ordinal apart. Joined on that, every result keeps the row id SCR sent.
 */
function SAS_BATCH_RESULTS(title: string): string {
  return `libname scrOut json;

* One row per scored row: the row id SCR returned, then the outputs;
proc sql;
    create table work.scored_results(drop=ordinal_data ordinal_data1) as
    select ids.element1 as row_id, out.*
    from scrOut.data_data as out
         left join scrOut.data as ids
         on ids.ordinal_data = out.ordinal_data - 1
    order by row_id;
quit;

title "${title}";
proc print data=work.scored_results noobs;
quit;
title;`;
}
