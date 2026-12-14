// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The node path of one request to a local container, read from the
 * container's log (utils/trace/perfLog.ts). Desktop app only: the log is
 * read through the container engine.
 */

import React from 'react';
import { Loading } from '../common/Loading';
import { NODE_PATH_LOGGER, type PerfRun } from '../../utils/trace/perfLog';

export type NodePathState =
  | { status: 'loading' }
  | { status: 'one'; run: PerfRun }
  /** loggerOn: whether the container runs with the logger at DEBUG or TRACE; null when unknown. */
  | { status: 'none'; loggerOn: boolean | null }
  | { status: 'several'; count: number }
  | { status: 'markLost' }
  | { status: 'error'; message: string };

interface Row {
  key: string;
  depth: number;
  name: string;
  stepId: string;
  seconds: number;
  sub: boolean;
}

/** Nodes in log order; a sub-decision's nodes go under the node that called it. */
function rowsOf(run: PerfRun, depth = 0, prefix = ''): Row[] {
  const rows: Row[] = [];
  run.nodes.forEach((node, i) => {
    const key = `${prefix}${i}`;
    node.inner.forEach((inner, j) => {
      rows.push({ key: `${key}s${j}`, depth, name: inner.packageName, stepId: '', seconds: inner.totalSeconds, sub: true });
      rows.push(...rowsOf(inner, depth + 1, `${key}s${j}.`));
    });
    if (node.stepId || node.inner.length === 0) {
      rows.push({ key, depth, name: node.name, stepId: node.stepId, seconds: node.seconds, sub: false });
    }
  });
  return rows;
}

export const formatSeconds = (s: number): string => {
  const ms = s * 1000;
  return `${ms < 0.1 ? ms.toFixed(3) : ms < 10 ? ms.toFixed(2) : ms.toFixed(0)} ms`;
};

export const ScrNodePath: React.FC<{ state: NodePathState }> = ({ state }) => (
  <div className="scr-log scr-nodepath">
    <h3 className="scr-log__title">Node path</h3>
    {state.status === 'loading' && <Loading message="Reading the container log..." />}
    {state.status === 'error' && <p className="scr-muted">The container log could not be read: {state.message}</p>}
    {state.status === 'none' &&
      (state.loggerOn === false ? (
        <p className="scr-muted">
          The container log has no node lines for this request. A decision writes them when{' '}
          <code>{NODE_PATH_LOGGER}</code> is DEBUG: add it in this container&apos;s settings under Local containers on
          the SCR Endpoints page.
        </p>
      ) : (
        <p className="scr-muted">
          The container log has no node lines for this request. The image may hold a model or a code file rather than a
          decision.
        </p>
      ))}
    {state.status === 'several' && (
      <p className="scr-muted">
        {state.count} decision runs were logged during this request, and the log lines carry no request ID, so the path
        of this one cannot be told apart. Score again while nothing else calls the container.
      </p>
    )}
    {state.status === 'markLost' && (
      <p className="scr-muted">More was logged during this request than the app reads back, so its lines were not found. Score again.</p>
    )}
    {state.status === 'one' && (
      <>
        <p className="scr-muted">
          From the container log (logger App.tk.SID.Perf): the nodes decision <strong>{state.run.packageName}</strong>{' '}
          ran, in the order the log lists them, with the time each took. Branch and condition nodes write no line.
        </p>
        <div className="sas-table__wrapper">
          <table className="sas-table sas-table--compact">
            <caption className="sr-only">Nodes the decision ran, from the container log</caption>
            <thead className="sas-table__head">
              <tr>
                <th scope="col" className="sas-table__th">#</th>
                <th scope="col" className="sas-table__th">Node</th>
                <th scope="col" className="sas-table__th">Step ID</th>
                <th scope="col" className="sas-table__th scr-nodepath__num">Time</th>
              </tr>
            </thead>
            <tbody>
              {rowsOf(state.run).map((row, i) => (
                <tr key={row.key} className="sas-table__row">
                  <td className="sas-table__td">{i + 1}</td>
                  <td className="sas-table__td" style={{ paddingLeft: `${0.5 + row.depth * 1.25}rem` }}>
                    {row.sub ? <>Sub-decision <strong>{row.name}</strong> (total)</> : row.name}
                  </td>
                  <td className="sas-table__td">{row.stepId ? <code>{row.stepId}</code> : '—'}</td>
                  <td className="sas-table__td scr-nodepath__num">{formatSeconds(row.seconds)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="sas-table__row">
                <th scope="row" colSpan={3} className="sas-table__td scr-nodepath__total">Total</th>
                <td className="sas-table__td scr-nodepath__num scr-nodepath__total">{formatSeconds(state.run.totalSeconds)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </>
    )}
  </div>
);
