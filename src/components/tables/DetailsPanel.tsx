// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What the server says about a table, as cards: for a CAS table its info,
 * memory, the file it was loaded from and its caslib; for a compute table
 * the facts the compute service reports. The catalog record behind the
 * Profile and Governance tabs gets a card of its own. Every card copies, and
 * "Open as SAS code" shows the code that reads the same facts.
 */

import React, { useEffect, useId, useState } from 'react';
import { Alert, Button, Loading } from '../common';
import { tableDetails, type DetailItem, type DetailSection, type TableDetails } from '../../api/tables/stats';
import { reviewLabel, type Governance } from '../../api/tables/catalog';
import { str } from '../../api/tables/profile';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import { copyCells } from '../../utils/tables/clipboard';
import { registerViewCache } from '../../utils/viewCaches';
import { CodeModal } from './CodeModal';
import { CopyButton, GovernanceLink } from './catalogBits';
import { formatBytes, formatStat, formatWhen } from './format';
import type { CatalogProfile } from './useCatalogProfile';

const cache = new Map<string, TableDetails>();
registerViewCache('tablesDetails', () => cache.clear());

/** A detail's value as text ('–' when there is none). */
function show(it: DetailItem): string {
  const v = it.value;
  if (v === null || v === undefined || v === '') return '–';
  switch (it.kind) {
    case 'count':
      return formatStat(Number(v));
    case 'bytes':
      return formatBytes(Number(v));
    case 'when':
      return formatWhen(String(v)) || String(v);
    case 'yesno':
      return v === true || Number(v) > 0 ? 'Yes' : 'No';
    default:
      return String(v);
  }
}

const Card: React.FC<{ section: DetailSection; children?: React.ReactNode }> = ({ section, children }) => {
  const id = useId();
  return (
    <section className="tdetails__card" aria-labelledby={id}>
      <div className="tdetails__card-head">
        <h3 id={id}>{section.title}</h3>
        <CopyButton get={() => ({ header: ['Item', 'Value'], rows: section.items.map((it) => [it.label, show(it)]) })} />
      </div>
      {section.items.length === 0 ? (
        <p className="tstats__muted">Nothing reported.</p>
      ) : (
        <dl className="tdetails__facts">
          {section.items.map((it) => (
            <div key={it.label}>
              <dt>{it.label}</dt>
              <dd className={it.kind === 'mono' ? 'tdetails__mono' : undefined}>{show(it)}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </section>
  );
};

interface Props {
  table: TableRef;
  catalog?: CatalogProfile | null;
  governance?: Governance | null;
}

export const DetailsPanel: React.FC<Props> = ({ table, catalog, governance }) => {
  const key = tableKey(table);
  const headId = useId();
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

  // The catalog record, when the table has one.
  const rec = governance?.table ?? null;
  const ra = (rec?.attributes ?? {}) as Record<string, unknown>;
  const kept = catalog?.versions.length ?? 0;
  const record: DetailSection | null = rec
    ? {
        id: 'catalog',
        title: 'Catalog record',
        items: [
          { label: 'Analysed', value: str(ra.analysisTimeStamp) || 'not yet', kind: ra.analysisTimeStamp ? 'when' : 'text' },
          { label: 'Record versions kept', value: catalog?.loading && kept === 0 ? 'reading…' : kept },
          { label: 'Review status', value: reviewLabel(str(ra.reviewStatus) || 'none') },
          { label: 'In the catalog since', value: rec.creationTimeStamp ?? null, kind: 'when' },
          { label: 'Record id', value: rec.id, kind: 'mono' },
        ],
      }
    : null;
  const all = record ? [...details.sections, record] : details.sections;

  const copyAll = () =>
    void copyCells(['Section', 'Item', 'Value'], all.flatMap((s) => s.items.map((it) => [s.title, it.label, show(it)]))).then((r) =>
      setCopied(r === 'failed' ? 'Could not copy.' : 'Copied.'),
    );

  return (
    <div className="tdetails tdetails--cards">
      <div className="tdetails__head">
        <div>
          <h2 id={headId} className="tdetails__title">Details</h2>
          <p className="tdetails__sub">
            {table.provider === 'cas'
              ? 'What the CAS server reports about the table'
              : 'What the compute service reports about the table'}
            {record ? ', and the catalog record behind the Profile and Governance tabs.' : '.'}
          </p>
        </div>
        <div className="tdetails__tools">
          <Button size="small" variant="tertiary" onClick={() => setShowCode(true)}>Open as SAS code</Button>
          <Button size="small" variant="tertiary" onClick={copyAll} title="Copy every section for Excel or Teams">Copy all</Button>
          <Button size="small" variant="tertiary" onClick={() => setFresh((n) => n + 1)}>Refresh</Button>
          <span className="tstats__muted" role="status" aria-live="polite">{copied}</span>
        </div>
      </div>

      <div className="tdetails__grid">
        {details.sections.map((s) => <Card key={s.id} section={s} />)}
        {record && (
          <Card section={record}>
            <p className="tdetails__link"><GovernanceLink instanceId={rec!.id} title="Opens the table in SAS Data Governance in a new window" /></p>
          </Card>
        )}
      </div>

      {details.columns.length > 0 && (
        <details className="tdetails__cols">
          <summary>Columns as CAS reports them ({details.columns.length.toLocaleString()})</summary>
          <div className="tdetails__cols-head">
            <CopyButton
              label="Copy the columns"
              get={() => ({
                header: ['#', 'Column', 'Label', 'Type', 'Length', 'Format'],
                rows: details.columns.map((c) => [c.id, c.name, c.label, c.type, c.length ?? '', c.format]),
              })}
            />
          </div>
          <div className="tdetails__cols-scroll">
            <table className="tdetails__table">
              <caption className="sr-only">Columns as CAS reports them</caption>
              <thead>
                <tr>
                  <th scope="col" className="tdetails__num">#</th>
                  <th scope="col">Column</th>
                  <th scope="col">Label</th>
                  <th scope="col">Type</th>
                  <th scope="col" className="tdetails__num">Length</th>
                  <th scope="col">Format</th>
                </tr>
              </thead>
              <tbody>
                {details.columns.map((c) => (
                  <tr key={`${c.id}-${c.name}`}>
                    <td className="tdetails__num">{c.id}</td>
                    <th scope="row">{c.name}</th>
                    <td>{c.label}</td>
                    <td>{c.type}</td>
                    <td className="tdetails__num">{c.length ?? ''}</td>
                    <td className="tdetails__mono">{c.format}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {showCode && <CodeModal title="The table's details as SAS code" code={details.code} onClose={() => setShowCode(false)} />}
    </div>
  );
};

export default DetailsPanel;
