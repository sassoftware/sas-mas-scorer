// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A new SAS Information Catalog analysis of one open table, started from the
 * Profile or the Governance view. TableView holds it, so both views show the
 * same run, and switching between them while it runs loses nothing. It is
 * done when the table's profile time moves on (an analysis job's status is
 * often empty, and the profile lands a little after the job ends).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analysisJob, jobFailed, profileTime, runAnalysis, type AnalysisJob } from '../../api/tables/catalog';
import type { TableRef } from '../../utils/tables/tableKey';

const POLL_MS = 5000;
const LIMIT_MS = 30 * 60_000;

export interface AnalysisState {
  started: number;
  job?: AnalysisJob;
  error?: string;
}

export interface AnalysisRun {
  /** The run in progress, or the one that failed; null when none. */
  state: AnalysisState | null;
  running: boolean;
  /** Only a CAS table can be analysed from here. */
  canRun: boolean;
  /** Set when a run finished, until the next one starts. */
  finished: number;
  start: () => void;
}

export function useAnalysisRun(table: TableRef, onFinished: () => void): AnalysisRun {
  const [state, setState] = useState<AnalysisState | null>(null);
  const [finished, setFinished] = useState(0);
  const alive = useRef(true);
  const done = useRef(onFinished);
  done.current = onFinished;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const canRun = table.provider === 'cas';
  const running = !!state && !state.error;

  const start = useCallback(() => {
    if (!canRun) return;
    const started = Date.now();
    const set = (s: AnalysisState | null) => alive.current && setState(s);
    set({ started });
    setFinished(0);
    void (async () => {
      try {
        const before = await profileTime(table);
        const job = await runAnalysis(table);
        set({ started, job });
        for (;;) {
          await new Promise((r) => setTimeout(r, POLL_MS));
          if (!alive.current) return;
          const j = await analysisJob(job.id).catch(() => job);
          set({ started, job: j });
          if (jobFailed(j.status)) throw new Error(`the analysis job ended with status ${j.status}`);
          const now = await profileTime(table);
          if (now !== null && (before === null || now > before)) break;
          if (Date.now() - started > LIMIT_MS) throw new Error('no new profile after 30 minutes; check the job in SAS Information Catalog');
        }
        if (!alive.current) return;
        set(null);
        setFinished(Date.now());
        done.current();
      } catch (e) {
        if (alive.current) setState((x) => x && { ...x, error: (e as Error).message });
      }
    })();
  }, [table, canRun]);

  return useMemo(() => ({ state, running, canRun, finished, start }), [state, running, canRun, finished, start]);
}
