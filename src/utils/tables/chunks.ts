// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** Requests a chunked read keeps open at once. */
export const CHUNK_CONCURRENCY = 4;

/**
 * Runs `run` on the ids `size` at a time, a few chunks at once, and joins the
 * results in the ids' order. A table with 2000 columns takes 20 chunks: read
 * one after another they cost 20 round trips, four at a time about 5.
 */
export async function inChunks<T>(
  ids: readonly string[],
  size: number,
  run: (chunk: string[]) => Promise<T[]>,
  concurrency = CHUNK_CONCURRENCY,
): Promise<T[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));
  const results: T[][] = new Array(chunks.length);
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const i = next++;
      results[i] = await run(chunks[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  return results.flat();
}
