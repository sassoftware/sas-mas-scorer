// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Icons of the Tables page. Two layers, neither carrying meaning by colour
 * alone: the provider badge (CAS or Compute, always with its text), and a
 * glyph per family of source type with a two-letter monogram, so types tell
 * apart without vendor logos (trademarks). Unknown types get the generic
 * plug. Every icon has its type named in text for assistive technology.
 */

import React from 'react';
import type { TableProvider } from '../../utils/tables/tableKey';

type Family = 'files' | 'cloud' | 'sasfile' | 'database' | 'warehouse' | 'bigdata' | 'generic';

interface TypeInfo {
  family: Family;
  mono: string;
  label: string;
}

const TYPES: Record<string, TypeInfo> = {
  path: { family: 'files', mono: 'Fs', label: 'Path (file system)' },
  dnfs: { family: 'files', mono: 'Df', label: 'DNFS (distributed file system)' },
  hdfs: { family: 'files', mono: 'Hd', label: 'HDFS' },
  v9: { family: 'files', mono: 'V9', label: 'SAS V9 library' },
  base: { family: 'files', mono: 'V9', label: 'SAS Base library' },
  s3: { family: 'cloud', mono: 'S3', label: 'Amazon S3' },
  adls: { family: 'cloud', mono: 'Az', label: 'Azure Data Lake Storage' },
  gcs: { family: 'cloud', mono: 'Gc', label: 'Google Cloud Storage' },
  spde: { family: 'sasfile', mono: 'Sp', label: 'SPD Engine' },
  xlsx: { family: 'sasfile', mono: 'Xl', label: 'Excel workbook' },
  json: { family: 'sasfile', mono: 'Js', label: 'JSON' },
  oracle: { family: 'database', mono: 'Or', label: 'Oracle' },
  postgres: { family: 'database', mono: 'Pg', label: 'PostgreSQL' },
  sqlserver: { family: 'database', mono: 'Ms', label: 'Microsoft SQL Server' },
  db2: { family: 'database', mono: 'D2', label: 'Db2' },
  mysql: { family: 'database', mono: 'My', label: 'MySQL' },
  teradata: { family: 'database', mono: 'Td', label: 'Teradata' },
  singlestore: { family: 'database', mono: 'S2', label: 'SingleStore' },
  singlestore_standard: { family: 'database', mono: 'S2', label: 'SingleStore' },
  snowflake: { family: 'warehouse', mono: 'Sf', label: 'Snowflake' },
  redshift: { family: 'warehouse', mono: 'Rs', label: 'Amazon Redshift' },
  bigquery: { family: 'warehouse', mono: 'Bq', label: 'Google BigQuery' },
  synapse: { family: 'warehouse', mono: 'Sy', label: 'Azure Synapse' },
  spark: { family: 'bigdata', mono: 'Sk', label: 'Spark' },
  databricks: { family: 'bigdata', mono: 'Db', label: 'Databricks' },
  hadoop: { family: 'bigdata', mono: 'Hd', label: 'Hadoop' },
  hive: { family: 'bigdata', mono: 'Hv', label: 'Hive' },
  impala: { family: 'bigdata', mono: 'Im', label: 'Impala' },
  odbc: { family: 'generic', mono: 'Od', label: 'ODBC' },
  jdbc: { family: 'generic', mono: 'Jd', label: 'JDBC' },
  cas: { family: 'database', mono: 'Ca', label: 'CAS (library on the CAS engine)' },
};

/** What a source type string is, case ignored; unknown types keep their own name. */
export function typeInfo(type: string | undefined): TypeInfo {
  const key = String(type ?? '').toLowerCase();
  if (TYPES[key]) return TYPES[key];
  if (key.startsWith('singlestore')) return TYPES.singlestore;
  if (!key) return { family: 'generic', mono: '?', label: 'Unknown type' };
  return { family: 'generic', mono: key.slice(0, 2).replace(/^./, (c) => c.toUpperCase()), label: type ?? key };
}

const GLYPHS: Record<Family, React.ReactNode> = {
  files: <path d="M3 6a1 1 0 011-1h5l2 2h9a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1z" />,
  cloud: <path d="M7 18h10a4 4 0 00.5-7.97A6 6 0 006.1 9.2 4.5 4.5 0 007 18z" />,
  sasfile: <path d="M6 3h8l4 4v14H6zM14 3v4h4" />,
  database: (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" />
    </>
  ),
  warehouse: (
    <>
      <path d="M6 14h12a3.5 3.5 0 00.4-7A5.5 5.5 0 008 6.4 4 4 0 006 14z" />
      <path d="M8 14v5c0 1 1.8 2 4 2s4-1 4-2v-5" />
    </>
  ),
  bigdata: <path d="M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4" />,
  generic: <path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 01-10 0zM12 16v5" />,
};

/** A source type icon: the family glyph and its monogram, named in text. */
export const SourceTypeIcon: React.FC<{ type?: string; hollow?: boolean }> = ({ type, hollow }) => {
  const info = typeInfo(type);
  return (
    <span className={`tables-type tables-type--${info.family}${hollow ? ' tables-type--hollow' : ''}`} title={info.label}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        {GLYPHS[info.family]}
      </svg>
      <span className="tables-type__mono" aria-hidden="true">{info.mono}</span>
      <span className="sr-only">{info.label}</span>
    </span>
  );
};

/** A table icon: a grid, hollow when the CAS table is not loaded, with an eye for a view. */
export const TableIcon: React.FC<{ loaded?: boolean; view?: boolean }> = ({ loaded = true, view }) => (
  <span className={`tables-table-icon${loaded ? '' : ' tables-table-icon--unloaded'}`} aria-hidden="true">
    {view ? (
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
        <circle cx="12" cy="12" r="2.5" />
      </svg>
    ) : (
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray={loaded ? undefined : '3 2'}>
        <rect x="3" y="4" width="18" height="16" rx="1.5" />
        <path d="M3 9h18M3 14h18M9 9v11" />
      </svg>
    )}
  </span>
);

/** The provider badge: a glyph and its name, always in text. */
export const ProviderBadge: React.FC<{ provider: TableProvider; compact?: boolean }> = ({ provider, compact }) => (
  <span className={`tables-provider tables-provider--${provider}`} title={provider === 'cas' ? 'CAS (in-memory)' : 'Compute (SAS session)'}>
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      {provider === 'cas' ? (
        <path d="M4 6h16v4H4zM4 14h16v4H4z" />
      ) : (
        <>
          <rect x="7" y="7" width="10" height="10" rx="1" />
          <path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" />
        </>
      )}
    </svg>
    {compact ? <span className="sr-only">{provider === 'cas' ? 'CAS' : 'Compute'}</span> : <span>{provider === 'cas' ? 'CAS' : 'Compute'}</span>}
  </span>
);

/** The × of a close or remove button (sized by IconButton). */
export const CloseIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M6 18L18 6M6 6l12 12" />
  </svg>
);
