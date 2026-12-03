// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useId } from 'react';
import { TRACE_LEVELS, TRACE_LEVEL_INPUT } from '../../utils/trace/contract';

interface TraceLevelPickerProps {
  value: number;
  onChange: (level: number) => void;
  disabled?: boolean;
}

/**
 * Sets the decision's trace level input. Shown in place of that input, which
 * the form leaves out; the value is sent with every run.
 */
export const TraceLevelPicker: React.FC<TraceLevelPickerProps> = ({ value, onChange, disabled }) => {
  const id = useId();
  const detail = TRACE_LEVELS.find((l) => l.value === value)?.detail;
  return (
    <div className="trace-level">
      <label className="trace-level__label" htmlFor={id}>
        Decision trace
      </label>
      <select
        id={id}
        className="sas-input trace-level__select"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
      >
        {TRACE_LEVELS.map((l) => (
          <option key={l.value} value={l.value}>
            {l.value} – {l.label}
          </option>
        ))}
      </select>
      <span className="trace-level__hint" id={`${id}-hint`}>
        {detail}. Sent as <code>{TRACE_LEVEL_INPUT}</code>.
      </span>
    </div>
  );
};
