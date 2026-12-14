// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState } from 'react';
import { Alert, Button, Loading, Modal } from '../common';
import { getDecisionSignature, getModule, getStep, type DecisionSignatureVariable } from '../../api';
import type { Module, Step } from '../../types';
import type { TraceBatch } from '../../utils/trace/playerStore';
import { SaveBatchScenariosDialog } from '../scoring/SaveBatchScenariosDialog';

interface TraceScenarioSaveProps {
  batch: TraceBatch;
  /** Record positions to save. */
  records: number[];
  onClose: () => void;
}

/**
 * Saves records of a traced batch as scenarios with the same dialog the
 * batch results use. The module, its step and the decision signature are
 * read first; the batch carries only their IDs.
 */
export const TraceScenarioSave: React.FC<TraceScenarioSaveProps> = ({ batch, records, onClose }) => {
  const [loaded, setLoaded] = useState<{ module: Module; step: Step; signature: DecisionSignatureVariable[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!batch.moduleId || !batch.stepId) return;
    let active = true;
    Promise.all([
      getModule(batch.moduleId),
      getStep(batch.moduleId, batch.stepId),
      getDecisionSignature(batch.sourceURI).catch(() => [] as DecisionSignatureVariable[]),
    ])
      .then(([module, step, signature]) => { if (active) setLoaded({ module, step, signature }); })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, [batch]);

  if (loaded) {
    return (
      <SaveBatchScenariosDialog
        module={loaded.module}
        sourceURI={batch.sourceURI}
        rows={records
          .map((i) => batch.records[i])
          .filter((r) => r?.outputs)
          .map((r) => ({
            input: r.inputs,
            output: { moduleId: loaded.module.id, stepId: loaded.step.id, executionState: 'completed' as const, outputs: r.outputs as never, links: [], version: 1 },
          }))}
        inputParameters={loaded.step.inputs ?? []}
        outputParameters={loaded.step.outputs ?? []}
        decisionSignature={loaded.signature}
        onClose={onClose}
      />
    );
  }

  return (
    <Modal
      title="Save as scenarios"
      onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {error || !batch.moduleId || !batch.stepId ? (
        <Alert variant="error">
          {error
            ? `The module ${batch.moduleName} could not be read: ${error}`
            : 'This batch does not say which module step it ran; run it again to save its records as scenarios.'}
        </Alert>
      ) : (
        <Loading message={`Reading the module ${batch.moduleName}…`} />
      )}
    </Modal>
  );
};

export default TraceScenarioSave;
