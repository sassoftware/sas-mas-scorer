// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** What the server says about a table: CAS table info and memory, or the compute table's facts. */

import React, { useEffect, useState } from 'react';
import { Alert, Button, Loading } from '../common';
import { tableDetails, type TableDetails } from '../../api/tables/stats';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { copyCells } from '../../utils/tables/clipboard';
import { registerViewCache } from '../../utils/viewCaches';
import { CodeModal } from './CodeModal';

const cache = new Map<string, TableDetails>();
registerViewCache('tablesDetails', () => cache.clear());

export const DetailsPanel: React.FC<{ table: TableRef }> = ({ table }) => {
  const key = tableKey(table);
  const [details, setDetails] = useState<TableDetails | null>(() => cache.get(key) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (fresh === 0 && cache.has(key)) {
      setDetails(cache.get(key)!);
      return;
    }
    let active = true;
    setError(null);
    tableDetails(table)
      .then((d) => {
        cache.set(key, d);
        if (active) setDetails(d);
      })
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [table, key, fresh]);

  if (error) return <Alert variant="error">{error}</Alert>;
  if (!details) return <Loading message="Reading the table's details…" />;

  return (
    <div className="tdetails">
      <div className="tcols__bar">
        <span className="tview__spacer" />
        <Button size="small" variant="secondary" onClick={() => setShowCode(true)}>Open as SAS code</Button>
        <Button
          size="small"
          variant="secondary"
          onClick={() =>
            void copyCells(['Section', 'Item', 'Value'], details.sections.flatMap((s) => s.items.map(([k, v]) => [s.title, k, v]))).then((r) =>
              setCopied(r === 'failed' ? 'Could not copy.' : 'Copied.'),
            )
          }
        >
          Copy
        </Button>
        <Button size="small" variant="tertiary" onClick={() => setFresh((n) => n + 1)}>Refresh</Button>
        <span className="tstats__muted" role="status" aria-live="polite">{copied}</span>
      </div>
      {details.sections.map((s) => (
        <section key={s.title} className="tdetails__section">
          <h3>{s.title}</h3>
          {s.items.length === 0 ? (
            <p className="tstats__muted">Nothing reported.</p>
          ) : (
            <dl className="tdetails__list">
              {s.items.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      ))}
      {showCode && <CodeModal title="The table's details as SAS code" code={details.code} onClose={() => setShowCode(false)} />}
    </div>
  );
};

export default DetailsPanel;
