// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The caslib names of the first CAS server, for a caslib dropdown. CASUSER
 * comes first (CASUSER(<user>) is listed as CASUSER, which every user can
 * write to), and `current` is kept in the list even when the server does not
 * list it. The list does not tell which caslibs the user may write to.
 */

import { useEffect, useState } from 'react';
import { listCaslibs, listCasServers } from '../../api/tables/casViewer';
import { SAS_NAME } from '../../api/casSession';

let cached: Promise<string[]> | null = null;

const load = (): Promise<string[]> => {
  if (!cached) {
    cached = listCasServers()
      .then((servers) => (servers[0] ? listCaslibs(servers[0].name) : []))
      .then((libs) => libs.map((l) => l.name).filter((n) => SAS_NAME.test(n)));
    cached.catch(() => { cached = null; });
  }
  return cached;
};

export function useCaslibNames(current: string, active = true): { options: string[]; loading: boolean; error: string | null } {
  const [names, setNames] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active || names) return;
    let live = true;
    load()
      .then((n) => { if (live) setNames(n); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [active, names]);

  const cur = current.trim().toUpperCase();
  const options = [...new Set(['CASUSER', ...(names ?? []), ...(cur ? [cur] : [])])];
  return { options, loading: active && !names && !error, error };
}
