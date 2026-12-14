// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useId, useState } from 'react';
import { UISettings } from '../../../types/uiBuilder';
import { getCaslibs, getCasServers } from '../../../api/cas';
import { SAS_NAME } from '../../../api/casRunLog';
import { MAX_BASE_LENGTH } from '../../../api/traceStore';

interface Props {
  settings: UISettings;
  onChange: (settings: UISettings) => void;
}

/** "Write each run to a CAS table": on/off, the CAS library and the table name. */
export const RunLogSettings: React.FC<Props> = ({ settings, onChange }) => {
  const id = useId();
  const log = settings.runLog;
  const [caslibs, setCaslibs] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!log || caslibs) return;
    let live = true;
    getCasServers()
      .then(servers => (servers[0] ? getCaslibs(servers[0].name) : []))
      .then(libs => { if (live) setCaslibs(libs.map(l => l.name).filter(n => SAS_NAME.test(n))); })
      .catch(e => { if (live) setLoadError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [log, caslibs]);

  const records = log?.format === 'records';
  const tableOk = !log || (SAS_NAME.test(log.table) && (!records || log.table.length <= MAX_BASE_LENGTH));
  return (
    <div className="ui-builder__config-field">
      <label>
        <input
          type="checkbox"
          checked={!!log}
          onChange={(e) => onChange({ ...settings, runLog: e.target.checked ? { caslib: 'CASUSER', table: 'MSS_RUN_LOG' } : undefined })}
          aria-describedby={`${id}-hint`}
        />
        {' '}Write each run to a CAS table
      </label>
      <span className="ui-builder__config-type-hint" id={`${id}-hint`}>
        After every run (also failed ones) a row is added. The table is created on the first run and kept in memory as a global table. App users need write access to the library. Inputs can be personal data: choose a library whose access fits.
      </span>
      {log && (
        <fieldset className="ui-builder__config-field">
          <legend>Format</legend>
          <label>
            <input
              type="radio"
              name={`${id}-format`}
              checked={!records}
              onChange={() => onChange({ ...settings, runLog: { ...log, format: undefined } })}
            />
            {' '}Run log: one row per run with the app, module, time, user and status, and the inputs and results as JSON text
          </label>
          <label>
            <input
              type="radio"
              name={`${id}-format`}
              checked={records}
              onChange={() => onChange({ ...settings, runLog: { ...log, format: 'records' } })}
            />
            {' '}Scored records: one column per input and result, and a decision&apos;s trace rows in a second table (<code>{log.table}_TRACE</code>), under the masks, drop rules and keep-for period kept with the table (set them with Save scored records on the Execute page). Opens on the decision&apos;s flow with Load traces from a table. Holds no user name.
          </label>
        </fieldset>
      )}
      {log && (
        <div className="ui-builder__config-row">
          <div className="ui-builder__config-field">
            <label htmlFor={`${id}-lib`}>CAS library</label>
            <select
              id={`${id}-lib`}
              className="sas-input"
              value={log.caslib}
              onChange={(e) => onChange({ ...settings, runLog: { ...log, caslib: e.target.value } })}
            >
              {[...new Set(['CASUSER', ...(caslibs ?? []), log.caslib])].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
            {loadError && <span className="ui-builder__config-type-hint">Could not list the libraries: {loadError}</span>}
          </div>
          <div className="ui-builder__config-field">
            <label htmlFor={`${id}-table`}>Table</label>
            <input
              id={`${id}-table`}
              className="sas-input"
              value={log.table}
              aria-invalid={!tableOk || undefined}
              aria-describedby={`${id}-table-hint`}
              onChange={(e) => onChange({ ...settings, runLog: { ...log, table: e.target.value } })}
            />
            <span className="ui-builder__config-type-hint" id={`${id}-table-hint`}>
              {records
                ? (tableOk ? `Letters, digits and underscores, up to ${MAX_BASE_LENGTH} (room for _SETTINGS).` : `Use letters, digits and underscores only, starting with a letter or underscore (up to ${MAX_BASE_LENGTH}).`)
                : (tableOk ? 'Letters, digits and underscores, up to 32.' : 'Use letters, digits and underscores only, starting with a letter or underscore (up to 32).')}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
