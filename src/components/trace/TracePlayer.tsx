// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../common';
import type { PlayFrame } from '../../utils/trace/player';
import type { TraceRun } from '../../utils/trace/playerStore';
import { isTraceVariableName } from '../../utils/trace/contract';
import { rowValueText } from '../../utils/trace/explain';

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
  const atEnd = index >= last;

  return (
    <section className="trace-player" aria-label="Decision trace player">
      <div>
        <h2 className="trace-player__title">{strip ? 'Played record' : 'Played run'}</h2>
        <p className="trace-player__meta">
          {run.moduleName} · {new Date(run.at).toLocaleTimeString()} ·{' '}
          {status === 'complete' ? 'path complete' : 'path stops'}
        </p>
      </div>
      {strip && (
        <div className="trace-player__strip" role="group" aria-label="Records">
          <Button variant="tertiary" size="small" onClick={strip.onPrevious} disabled={!strip.onPrevious} aria-label="Previous record">
            ‹ Record
          </Button>
          <span className="trace-player__strip-label" aria-live="polite">{strip.label}</span>
          <Button variant="tertiary" size="small" onClick={strip.onNext} disabled={!strip.onNext} aria-label="Next record">
            Record ›
          </Button>
        </div>
      )}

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
        <Button variant="tertiary" size="small" onClick={() => onIndex(0)} disabled={index === 0} aria-label="First step">
          «
        </Button>
        <Button variant="tertiary" size="small" onClick={() => onIndex(index - 1)} disabled={index === 0} aria-label="Previous step">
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
        >
          {playing ? 'Pause' : atEnd ? 'Replay' : 'Play'}
        </Button>
        <Button variant="tertiary" size="small" onClick={() => onIndex(index + 1)} disabled={atEnd} aria-label="Next step">
          ›
        </Button>
        <Button variant="tertiary" size="small" onClick={() => onIndex(last)} disabled={atEnd} aria-label="Last step">
          »
        </Button>
        <span className="trace-player__position" aria-hidden="true">
          {index + 1} / {frames.length}
        </span>
      </div>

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

      {frame.values.size > 0 && (
        <div>
          <h3 className="trace-player__section-title">Watched values so far</h3>
          <dl className="trace-player__vars">
            {[...frame.values.values()].map((v) => (
              <React.Fragment key={v.id}>
                <dt>{v.id}</dt>
                <dd>{rowValueText(v)}</dd>
              </React.Fragment>
            ))}
          </dl>
        </div>
      )}

      {run.inputs && Object.keys(run.inputs).length > 0 && (
        <details>
          <summary className="trace-player__section-title">Inputs of the run</summary>
          <dl className="trace-player__vars">
            {Object.entries(run.inputs)
              .filter(([name]) => !isTraceVariableName(name))
              .map(([name, value]) => (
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
