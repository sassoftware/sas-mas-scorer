// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The SAS code behind a result, to read, copy and run elsewhere. */

import React, { useState } from 'react';
import { Button, Modal } from '../common';
import { copyText } from '../../utils/apiErrors';

interface Props {
  title: string;
  code: string;
  note?: string;
  onClose: () => void;
}

export const CodeModal: React.FC<Props> = ({ title, code, note, onClose }) => {
  const [copied, setCopied] = useState('');
  return (
    <Modal
      title={title}
      onClose={onClose}
      size="large"
      footer={
        <>
          <span className="tables-code__copied" role="status" aria-live="polite">{copied}</span>
          <Button
            variant="secondary"
            onClick={() => void copyText(code).then((ok) => setCopied(ok ? 'Copied.' : 'Could not copy; select the code and copy it.'))}
          >
            Copy code
          </Button>
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      {note && <p className="tables-code__note">{note}</p>}
      <pre className="tables-code" tabIndex={0} aria-label="SAS code">
        <code>{code}</code>
      </pre>
    </Modal>
  );
};

export default CodeModal;
