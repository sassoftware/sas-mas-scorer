// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../common';
import type { PlayFrame } from '../../utils/trace/player';
import type { TraceRun } from '../../utils/trace/playerStore';
import { isTraceVariableName } from '../../utils/trace/contract';
import { rowValueText } from '../../utils/trace/explain';
import type { TraceRow } from '../../utils/trace/contract';
import { copyText } from '../../utils/apiErrors';

interface TracePlayerProps {
  run: TraceRun;
  frames: PlayFrame[];
  /** complete, or stopped with the reason in the last frame's lines. */
  status: 'complete' | 'stopped';
  index: number;
  onIndex: (index: number) => void;
  /** Left out where the player cannot be closed (the views on the execution screens). */
  onClose?: () => void;
  /** Label of the close button; "Stop playing" by default. */
  closeLabel?: string;
  /** A record of a batch: where it sits in the list it was opened from, and moving through that list. */
  strip?: {
    label: string;
    onPrevious?: () => void;
    onNext?: () => void;
  };
}

/** Time between steps while playing. */
const PLAY_INTERVAL_MS = 1200;

const MAX_VALUE_CHARS = 80;

/** A value as copied: whole, unquoted, a list or DataGrid as JSON. */
function copyValue(v: unknown): string {
  if (v === null || v === undefined) return '';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/** A watched value as copied: its number or text, empty when missing. */
function copyRowValue(row: TraceRow): string {
  return row.num !== null ? String(row.num) : row.chr ?? '';
}

/**
 * Name and value pairs as tab-separated lines, so they paste into a
 * spreadsheet as two columns; tabs and line breaks in a value become spaces.
 */
function toLines(pairs: Array<[string, string]>): string {
  return pairs.map(([name, value]) => `${name}\t${value.replace(/[\t\r\n]+/g, ' ')}`).join('\n');
}

/** Where a key is typed into, or moves something of its own: the player leaves it alone. */
const OWN_KEYS = 'input, textarea, select, [contenteditable="true"], [role="slider"], [role="tab"]';

/**
 * The player's shortcut for a key, if any. Keys pressed in a field, in an
 * open dialog are not taken. Space stays with a focused button (it presses
 * it) and with the diagram (it pans there, and opens a focused node or link).
 */
function shortcutOf(e: KeyboardEvent): 'first' | 'previous' | 'next' | 'last' | 'play' | 'previousRecord' | 'nextRecord' | null {
  if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return null;
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest(OWN_KEYS)) return null;
  if (document.querySelector('[aria-modal="true"]')) return null;
  switch (e.key) {
    case 'ArrowLeft': return e.shiftKey ? 'previousRecord' : 'previous';
    case 'ArrowRight': return e.shiftKey ? 'nextRecord' : 'next';
    case 'Home': return e.shiftKey ? null : 'first';
    case 'End': return e.shiftKey ? null : 'last';
    case 'k':
    case 'K': return e.shiftKey ? null : 'play';
    case ' ': return e.shiftKey || target?.closest('button, a, summary, .react-flow') ? null : 'play';
    default: return null;
  }
}

function shortValue(v: unknown): string {
  if (v === null || v === undefined) return 'missing';
  const text = typeof v === 'string' ? `'${v}'` : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS - 1)}…` : text;
}

/**
 * Steps a traced run through the flow diagram: where it went, what each
 * step's trace rows say, and the watched values so far. Everything shown
 * comes from the run's trace and outputs.
 */
export const TracePlayer: React.FC<TracePlayerProps> = ({ run, frames, status, index, onIndex, onClose, closeLabel, strip }) => {
  const [playing, setPlaying] = useState(false);
  const last = frames.length - 1;
  const frame = frames[Math.min(index, last)];
  const listRef = useRef<HTMLOListElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // What the last copy did, said in a live region and cleared after a while.
  const [copyNote, setCopyNote] = useState('');
  useEffect(() => {
    if (!copyNote) return;
    const timer = window.setTimeout(() => setCopyNote(''), 2500);
    return () => window.clearTimeout(timer);
  }, [copyNote]);
  const copy = async (text: string, what: string) => {
    setCopyNote((await copyText(text)) ? `Copied ${what}.` : `Could not copy ${what}: the clipboard is blocked here.`);
  };
  const atEndNow = index >= last;

  // Keyboard: ← → step, Home / End first and last step, Space or K play and
  // pause, Shift+← / Shift+→ the previous and next record. Only while the
  // player is shown (a hidden tab's player stays quiet).
  const keys = useRef({ index, last, atEnd: atEndNow, onIndex, strip });
  keys.current = { index, last, atEnd: atEndNow, onIndex, strip };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const section = sectionRef.current;
      if (!section || section.offsetParent === null) return;
      const action = shortcutOf(e);
      if (!action) return;
      const k = keys.current;
      const move = (to: number) => {
        setPlaying(false);
        k.onIndex(Math.max(0, Math.min(to, k.last)));
      };
      switch (action) {
        case 'first': move(0); break;
        case 'previous': move(k.index - 1); break;
        case 'next': move(k.index + 1); break;
        case 'last': move(k.last); break;
        case 'play':
          if (k.atEnd) k.onIndex(0);
          setPlaying((p) => !p);
          break;
        case 'previousRecord':
          if (!k.strip?.onPrevious) return;
          setPlaying(false);
          k.strip.onPrevious();
          break;
        case 'nextRecord':
          if (!k.strip?.onNext) return;
          setPlaying(false);
          k.strip.onNext();
          break;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!playing) return;
    if (index >= last) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => onIndex(index + 1), PLAY_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [playing, index, last, onIndex]);

  // Keep the current step in view in the list, without moving the page.
  useEffect(() => {
    const item = listRef.current?.querySelector<HTMLElement>('[aria-current="step"]');
    const list = listRef.current;
    if (!item || !list) return;
    if (item.offsetTop < list.scrollTop || item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = item.offsetTop - list.clientHeight / 2;
    }
  }, [index]);

  if (!frame) return null;

  const results = run.outputs.filter((o) => !isTraceVariableName(o.name));
  const inputs = run.inputs ? Object.entries(run.inputs).filter(([name]) => !isTraceVariableName(name)) : [];
  const atEnd = index >= last;
  const watched = [...frame.values.values()];

  const copyWatched = () => copy(toLines(watched.map((v) => [v.id, copyRowValue(v)])), 'the watched values');
  const copyInputs = () => copy(toLines(inputs.map(([name, value]) => [name, copyValue(value)])), 'the inputs');
  const copyOutputs = () => copy(toLines(results.map((o) => [o.name, copyValue(o.value)])), 'the outputs');
  // The whole run as text: the path with what the trace says at each step,
  // then the watched values at the end, the inputs and the outputs.
  const copyAll = () => {
    const end = frames[last];
    const parts = [
      `${run.moduleName} · ${status === 'complete' ? 'path complete' : 'path stops'}`,
      '',
      'Path',
      ...frames.flatMap((f, i) => [`${i + 1}. ${f.label}`, ...f.lines.map((l) => `   ${l.tone === 'warn' ? 'Note: ' : ''}${l.text}`)]),
    ];
    if (end.values.size > 0) parts.push('', 'Watched values at the end', toLines([...end.values.values()].map((v) => [v.id, copyRowValue(v)])));
    if (inputs.length > 0) parts.push('', 'Inputs', toLines(inputs.map(([name, value]) => [name, copyValue(value)])));
    if (results.length > 0) parts.push('', 'Outputs', toLines(results.map((o) => [o.name, copyValue(o.value)])));
    void copy(parts.join('\n'), 'the path and values');
  };

  return (
    <section className="trace-player" aria-label="Decision trace player" ref={sectionRef}>
      <div>
        <h2 className="trace-player__title">{strip ? 'Played record' : 'Played run'}</h2>
        <p className="trace-player__meta">
          {run.moduleName} · {new Date(run.at).toLocaleTimeString()} ·{' '}
          {status === 'complete' ? 'path complete' : 'path stops'}
        </p>
      </div>
      {strip && (
        <div className="trace-player__strip" role="group" aria-label="Records">
          <Button variant="tertiary" size="small" onClick={strip.onPrevious} disabled={!strip.onPrevious} aria-label="Previous record" aria-keyshortcuts="Shift+ArrowLeft">
            ‹ Record
          </Button>
          <span className="trace-player__strip-label" aria-live="polite">{strip.label}</span>
          <Button variant="tertiary" size="small" onClick={strip.onNext} disabled={!strip.onNext} aria-label="Next record" aria-keyshortcuts="Shift+ArrowRight">
            Record ›
          </Button>
        </div>
      )}

      <div className="trace-player__copy">
        <Button
          variant="tertiary"
          size="small"
          onClick={copyAll}
          title="Copy the path, what the trace says at each step, the watched values, the inputs and the outputs as text"
        >
          Copy path and values
        </Button>
        <span className="trace-player__copy-note" role="status" aria-live="polite">{copyNote}</span>
      </div>

      <div className="trace-player__now" aria-live="polite">
        <span className="sr-only">
          Step {index + 1} of {frames.length}:{' '}
        </span>
        <span className="trace-player__now-label">{frame.label}</span>
        {frame.lines.length > 0 && (
          <ul>
            {frame.lines.map((l, i) => (
              <li key={i}>
                {l.tone === 'warn' && <strong>Note: </strong>}
                {l.text}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="trace-player__transport">
        <Button variant="tertiary" size="small" onClick={() => onIndex(0)} disabled={index === 0} aria-label="First step" aria-keyshortcuts="Home">
          «
        </Button>
        <Button variant="tertiary" size="small" onClick={() => onIndex(index - 1)} disabled={index === 0} aria-label="Previous step" aria-keyshortcuts="ArrowLeft">
          ‹
        </Button>
        <Button
          variant="secondary"
          size="small"
          onClick={() => {
            if (atEnd) onIndex(0);
            setPlaying((p) => !p);
          }}
          aria-pressed={playing}
          aria-keyshortcuts="Space K"
        >
          {playing ? 'Pause' : atEnd ? 'Replay' : 'Play'}
        </Button>
        <Button variant="tertiary" size="small" onClick={() => onIndex(index + 1)} disabled={atEnd} aria-label="Next step" aria-keyshortcuts="ArrowRight">
          ›
        </Button>
        <Button variant="tertiary" size="small" onClick={() => onIndex(last)} disabled={atEnd} aria-label="Last step" aria-keyshortcuts="End">
          »
        </Button>
        <span className="trace-player__position" aria-hidden="true">
          {index + 1} / {frames.length}
        </span>
      </div>

      <details className="trace-player__keys">
        <summary>Keyboard shortcuts</summary>
        <ul>
          <li><kbd>←</kbd> <kbd>→</kbd> previous and next step</li>
          <li><kbd>Home</kbd> <kbd>End</kbd> first and last step</li>
          <li><kbd>Space</kbd> or <kbd>K</kbd> play and pause</li>
          {strip && <li><kbd>Shift</kbd>+<kbd>←</kbd> <kbd>Shift</kbd>+<kbd>→</kbd> previous and next record</li>}
        </ul>
        <p>They work anywhere on the page except in a field or a dialog; on the diagram, use K to play.</p>
      </details>

      <ol className="trace-player__steps" ref={listRef} aria-label="Steps of the run">
        {frames.map((f, i) => (
          <li key={`${f.nodeId}-${i}`}>
            <button
              type="button"
              className={`trace-player__step${i > index ? ' trace-player__step--later' : ''}`}
              aria-current={i === index ? 'step' : undefined}
              onClick={() => {
                setPlaying(false);
                onIndex(i);
              }}
            >
              <span className="trace-player__step-number">{i + 1}</span>
              <span className="trace-player__step-label">{f.label}</span>
            </button>
          </li>
        ))}
      </ol>

      {watched.length > 0 && (
        <div>
          <div className="trace-player__section-head">
            <h3 className="trace-player__section-title">Watched values so far</h3>
            <Button variant="tertiary" size="small" onClick={copyWatched} aria-label="Copy the watched values so far" title="Copy as name and value, one per line (pastes into a spreadsheet as two columns)">
              Copy
            </Button>
          </div>
          <dl className="trace-player__vars">
            {watched.map((v) => (
              <React.Fragment key={v.id}>
                <dt>{v.id}</dt>
                <dd>{rowValueText(v)}</dd>
              </React.Fragment>
            ))}
          </dl>
        </div>
      )}

      {inputs.length > 0 && (
        <details>
          <summary className="trace-player__section-title">Inputs of the run</summary>
          <Button variant="tertiary" size="small" onClick={copyInputs} aria-label="Copy the inputs of the run" title="Copy as name and value, one per line (pastes into a spreadsheet as two columns)">
            Copy
          </Button>
          <dl className="trace-player__vars">
            {inputs.map(([name, value]) => (
              <React.Fragment key={name}>
                <dt>{name}</dt>
                <dd>{shortValue(value)}</dd>
              </React.Fragment>
            ))}
          </dl>
        </details>
      )}

      {results.length > 0 && (
        <details open={atEnd}>
          <summary className="trace-player__section-title">Outputs of the run</summary>
          <Button variant="tertiary" size="small" onClick={copyOutputs} aria-label="Copy the outputs of the run" title="Copy as name and value, one per line (pastes into a spreadsheet as two columns)">
            Copy
          </Button>
          <dl className="trace-player__vars">
            {results.map((o) => (
              <React.Fragment key={o.name}>
                <dt>{o.name}</dt>
                <dd>{shortValue(o.value)}</dd>
              </React.Fragment>
            ))}
          </dl>
        </details>
      )}

      {onClose && (
        <Button variant="tertiary" size="small" onClick={onClose}>
          {closeLabel ?? 'Stop playing'}
        </Button>
      )}
    </section>
  );
};

export default TracePlayer;
