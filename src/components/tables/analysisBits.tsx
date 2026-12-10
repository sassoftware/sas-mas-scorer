// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The button that starts a catalog analysis, and the line that follows it. Shared by the Profile and Governance views. */

import React from 'react';
import { Alert, Button } from '../common';
import type { AnalysisRun } from './useAnalysisRun';

export const AnalysisButton: React.FC<{
  run: AnalysisRun;
  /** "Run a new analysis" when the table has a profile already. */
  again?: boolean;
  variant?: 'primary' | 'secondary' | 'tertiary';
}> = ({ run, again, variant = 'secondary' }) => (
  <Button
    size="small"
    variant={variant}
    onClick={run.start}
    loading={run.running}
    disabled={!run.canRun || run.running}
    title={run.canRun ? undefined : 'Run the analysis of a compute table in SAS Information Catalog'}
  >
    {run.running ? 'Analysis running…' : again ? 'Run a new analysis' : 'Run an analysis'}
  </Button>
);

/** How long the run has gone, why it stopped, or that it finished. */
export const AnalysisStatus: React.FC<{ run: AnalysisRun }> = ({ run }) => {
  const s = run.state;
  if (!s && !run.finished) return null;
  return (
    <div className="tgov__analysis" role="status" aria-live="polite">
      {s?.error ? (
        <Alert variant="error">The analysis did not finish: {s.error}</Alert>
      ) : s ? (
        <p>
          Analysis running for {Math.round((Date.now() - s.started) / 1000)} s{s.job?.status ? ` (${s.job.status})` : ''}. It usually takes a
          few minutes; you can keep working, here or on another tab.
        </p>
      ) : (
        <p className="tview__status">The analysis finished; the profile is the new one.</p>
      )}
    </div>
  );
};
