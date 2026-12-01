// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useMemo, useState } from 'react';
import { Card, CardBody, CardHeader } from '../common/Card';
import { Button } from '../common/Button';
import type { ScrEndpointInfo } from '../../api/scr';
import { generateScrApiCode, scrApiModeLabels, type ScrApiCodeMode } from '../../utils/scrApiCode';

type Language = 'python' | 'javascript' | 'sas';

const LANGUAGES: { value: Language; label: string }[] = [
  { value: 'python', label: 'Python' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'sas', label: 'SAS' },
];

interface ScrApiCallCardProps {
  info: ScrEndpointInfo;
  onClose: () => void;
}

/**
 * "View API Call" for an SCR endpoint: code that scores it from Python,
 * JavaScript or SAS, for one row or many, in the shape this container
 * takes (single records or batches).
 */
export const ScrApiCallCard: React.FC<ScrApiCallCardProps> = ({ info, onClose }) => {
  const [language, setLanguage] = useState<Language>('python');
  const [mode, setMode] = useState<ScrApiCodeMode>('single');
  const [copied, setCopied] = useState(false);
  const labels = scrApiModeLabels(info);

  const code = useMemo(() => generateScrApiCode(info, mode), [info, mode]);
  const text = language === 'python' ? code.pythonCode : language === 'sas' ? code.sasCode : code.javascriptCode;

  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined
    );
  };

  return (
    <Card className="score-panel__api-card">
      <CardHeader
        actions={
          <div className="score-panel__api-actions">
            <div className="score-panel__language-toggle" role="group" aria-label="Language">
              {LANGUAGES.map((l) => (
                <Button
                  key={l.value}
                  variant={language === l.value ? 'primary' : 'tertiary'}
                  size="small"
                  aria-pressed={language === l.value}
                  onClick={() => setLanguage(l.value)}
                >
                  {l.label}
                </Button>
              ))}
            </div>
            <Button variant="tertiary" size="small" onClick={copy}>
              {copied ? 'Copied' : 'Copy Code'}
            </Button>
            <Button variant="tertiary" size="small" onClick={onClose}>
              Close
            </Button>
          </div>
        }
      >
        <h3>API Call Example</h3>
      </CardHeader>
      <CardBody>
        <div className="score-panel__api-mode-toggle" role="group" aria-label="Rows">
          {(['single', 'many'] as const).map((m) => (
            <Button
              key={m}
              variant={mode === m ? 'primary' : 'tertiary'}
              size="small"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {labels[m]}
            </Button>
          ))}
        </div>
        <p className="scr-api__note">
          {info.mode === 'batch'
            ? 'This container runs in batch mode: requests carry numbered rows, and one wrong row fails its whole request.'
            : 'One record per request.'}{' '}
          SAS Container Runtime has no authentication of its own; add whatever the ingress or proxy in front of it asks for.
          {info.inputsRequired && ' This image requires every input in every request.'}
        </p>
        <pre className="score-panel__source-code">
          <code>{text}</code>
        </pre>
      </CardBody>
    </Card>
  );
};
