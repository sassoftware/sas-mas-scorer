// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The columns of a table: name, type, length, format and label, the terms
 * and notes the catalog has on each, and (on request) a profile of every
 * column at once on the rows the current filter keeps.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button } from '../common';
import { tableProfile, type TableProfile } from '../../api/tables/stats';
import type { Governance } from '../../api/tables/catalog';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import type { GridColumn } from '../../utils/tables/where';
import { copyCells, type Cell } from '../../utils/tables/clipboard';
import { registerViewCache } from '../../utils/viewCaches';
import { formatPct, formatStat } from './format';
import { CodeModal } from './CodeModal';

const profiles = new Map<string, TableProfile>();
registerViewCache('tablesProfiles', () => profiles.clear());

interface Props {
  table: TableRef;
  columns: GridColumn[];
  where: string;
  governance: Governance | null;
  onOpenStats: (c: GridColumn) => void;
}

export const ColumnsPanel: React.FC<Props> = ({ table, columns, where, governance, onOpenStats }) => {
  const key = `${tableKey(table)}|${where}`;
  const [profile, setProfile] = useState<TableProfile | null>(() => profiles.get(key) ?? null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    setProfile(profiles.get(key) ?? null);
    setError(null);
  }, [key]);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const p = await tableProfile(table, columns, where);
      profiles.set(key, p);
      setProfile(p);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const byCol = useMemo(() => new Map((profile?.columns ?? []).map((c) => [c.column.toUpperCase(), c])), [profile]);
  const catalogCol = useMemo(
    () => new Map((governance?.columns ?? []).map((c) => [c.instance.name.toUpperCase(), c])),
    [governance],
  );

  const shown = useMemo(() => {
    const f = find.trim().toUpperCase();
    if (!f) return columns;
    return columns.filter(
      (c) => c.name.toUpperCase().includes(f) || (c.label ?? '').toUpperCase().includes(f) ||
        (catalogCol.get(c.name.toUpperCase())?.terms ?? []).some((t) => t.name.toUpperCase().includes(f)),
    );
  }, [columns, find, catalogCol]);

  const rows = (): Cell[][] =>
    columns.map((c, i) => {
      const p = byCol.get(c.name.toUpperCase());
      const cat = catalogCol.get(c.name.toUpperCase());
      return [
        i + 1, c.name, c.kind === 'num' ? 'Numeric' : 'Character', c.length, c.format, c.label,
        p ? p.nmiss : '', p && profile ? formatPct(p.nmiss, profile.rows) : '', p?.distinct ?? '', p?.min, p?.max, p?.mean,
        (cat?.terms ?? []).map((t) => t.name).join('; '),
      ];
    });

  const header = ['#', 'Column', 'Type', 'Length', 'Format', 'Label', 'Missing', 'Missing %', 'Distinct', 'Min', 'Max', 'Mean', 'Terms'];

  return (
    <div className="tcols">
      <div className="tcols__bar">
        <label className="tcols__find">
          <span>Find a column</span>
          <input type="search" className="sas-input" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, label or term" />
        </label>
        <span className="tview__spacer" />
        <Button size="small" onClick={() => void run()} loading={running}>
          {profile ? 'Profile again' : 'Profile all columns'}
        </Button>
        {profile && (
          <Button size="small" variant="secondary" onClick={() => setShowCode(true)}>
            Open as SAS code
          </Button>
        )}
        <Button
          size="small"
          variant="secondary"
          onClick={() => void copyCells(header, rows()).then((r) => setCopied(r === 'failed' ? 'Could not copy.' : 'Copied.'))}
        >
          Copy
        </Button>
        <span className="tstats__muted" role="status" aria-live="polite">{copied}</span>
      </div>
      <p className="tcols__note">
        {profile
          ? <>Profiled {formatStat(profile.rows)} rows{profile.where ? <> matching <code>{profile.where}</code></> : ''}.{profile.skipped > 0 ? ` The last ${profile.skipped} columns were left out; open a column's statistics for them.` : ''}</>
          : `Profile all columns counts missing and distinct values of every column${where ? ' on the rows the filter keeps' : ''}; numbers also get their range and mean. Click a column for its full statistics.`}
      </p>
      {error && <Alert variant="error">{error}</Alert>}
      <div className="tcols__scroll">
        <table className="tcols__table">
          <thead>
            <tr>
              <th scope="col" className="tcols__num">#</th>
              <th scope="col">Column</th>
              <th scope="col">Type</th>
              <th scope="col" className="tcols__num">Length</th>
              <th scope="col">Format</th>
              <th scope="col">Label</th>
              <th scope="col" className="tcols__num">Missing</th>
              <th scope="col" className="tcols__num">Distinct</th>
              <th scope="col" className="tcols__num">Min</th>
              <th scope="col" className="tcols__num">Max</th>
              <th scope="col" className="tcols__num">Mean</th>
              <th scope="col">Terms and notes</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => {
              const p = byCol.get(c.name.toUpperCase());
              const cat = catalogCol.get(c.name.toUpperCase());
              const missPct = p && profile && profile.rows ? (p.nmiss / profile.rows) * 100 : null;
              return (
                <tr key={c.name}>
                  <td className="tcols__num">{columns.indexOf(c) + 1}</td>
                  <th scope="row">
                    <button type="button" className="tcols__name" onClick={() => onOpenStats(c)} title="Open the column's statistics">
                      {c.name}
                    </button>
                  </th>
                  <td>{c.kind === 'num' ? 'Numeric' : 'Character'}</td>
                  <td className="tcols__num">{c.length ?? ''}</td>
                  <td className="tcols__mono">{c.format ?? ''}</td>
                  <td>{c.label && c.label !== c.name ? c.label : ''}</td>
                  <td className="tcols__num">
                    {p ? (
                      <span className="tcols__miss">
                        {formatStat(p.nmiss)}
                        {missPct !== null && p.nmiss > 0 && (
                          <>
                            <span className="tstats__muted"> {formatPct(p.nmiss, profile?.rows ?? 0)}</span>
                            <span className="tcols__missbar" aria-hidden="true"><span style={{ width: `${Math.max(2, missPct)}%` }} /></span>
                          </>
                        )}
                      </span>
                    ) : ''}
                  </td>
                  <td className="tcols__num">{p?.distinct === null || p?.distinct === undefined ? '' : formatStat(p.distinct)}</td>
                  <td className="tcols__num">{formatStat(p?.min)}</td>
                  <td className="tcols__num">{formatStat(p?.max)}</td>
                  <td className="tcols__num">{formatStat(p?.mean)}</td>
                  <td>
                    {(cat?.terms ?? []).map((t) => (
                      <span key={t.relId} className="tables-chip tables-chip--term" title={t.description}>{t.name}</span>
                    ))}
                    {(cat?.notes.length ?? 0) > 0 && (
                      <span className="tables-chip tables-chip--muted" title={cat!.notes.map((n) => n.contents).join('\n\n')}>
                        {cat!.notes.length} {cat!.notes.length === 1 ? 'note' : 'notes'}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && <p className="tcols__none">No column matches “{find}”.</p>}
      </div>
      {showCode && profile && (
        <CodeModal title="The column profile as SAS code" code={profile.code} onClose={() => setShowCode(false)} />
      )}
    </div>
  );
};

export default ColumnsPanel;
