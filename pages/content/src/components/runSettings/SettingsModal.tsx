import type React from 'react';
import { useEffect, useState } from 'react';
import { useUIStore } from '../../stores/ui.store';
import { DiagnosticsRow } from './DiagnosticsRow';
import { Modal } from './Modal';

/** Read once: after an update the page's old script can no longer ask the browser for it. */
const VERSION = chrome.runtime.getManifest().version;

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

interface SecondsFieldProps {
  id: string;
  label: string;
  help: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (seconds: number) => void;
}

/** Numeric seconds input that commits on blur / Enter and reverts invalid input. */
const SecondsField: React.FC<SecondsFieldProps> = ({ id, label, help, value, min, max, step, onCommit }) => {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const n = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(n)) setDraft(String(value));
    else onCommit(n);
  };

  return (
    <div className="ase-settings-field">
      <label htmlFor={id} className="ase-settings-field-text">
        <span className="ase-form-label">{label}</span>
        <span className="ase-form-help">{help}</span>
      </label>
      <div className="ase-settings-field-control">
        <input
          id={id}
          className="ase-input"
          type="number"
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={e => {
            if (e.key === 'Enter') commit();
          }}
        />
        <span>s</span>
      </div>
    </div>
  );
};

/** General AIStudioEnhancer settings: timeouts and diagnostics. */
export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose }) => {
  const unreachableSec = useUIStore(s => s.mcpUnreachableTimeoutSec);
  const setUnreachableSec = useUIStore(s => s.setMcpUnreachableTimeoutSec);
  const toolTimeoutSec = useUIStore(s => s.toolCallTimeoutSec);
  const setToolTimeoutSec = useUIStore(s => s.setToolCallTimeoutSec);
  const retrySec = useUIStore(s => s.internalErrorRetrySec);
  const setRetrySec = useUIStore(s => s.setInternalErrorRetrySec);

  if (!open) return null;

  return (
    <Modal
      id="ase-settings-modal-title"
      title="Settings"
      closeLabel="Close settings"
      status={`v${VERSION}`}
      compact
      onClose={onClose}>
      <div className="ase-modal-body">
        <p className="ase-settings-section-title">Tool calls</p>
        <SecondsField
          id="ase-settings-tool-timeout"
          label="Tool call timeout"
          help="How long one MCP tool may run before it fails with a timeout error."
          value={toolTimeoutSec}
          min={5}
          max={3600}
          step={5}
          onCommit={setToolTimeoutSec}
        />
        <SecondsField
          id="ase-settings-unreachable-timeout"
          label="Wait for an unreachable server"
          help="Tool calls re-run when the MCP server is back; after this long Gemini gets an error instead (0 = at once)."
          value={unreachableSec}
          min={0}
          max={3600}
          step={10}
          onCommit={setUnreachableSec}
        />

        <p className="ase-settings-section-title">Internal errors</p>
        <SecondsField
          id="ase-settings-internal-error-retry"
          label="Pause before a retry"
          help="How long to wait after each internal error before the reply is rerun."
          value={retrySec}
          min={1}
          max={3600}
          step={1}
          onCommit={setRetrySec}
        />

        <p className="ase-settings-section-title">Diagnostics</p>
        <DiagnosticsRow />
      </div>

      <div className="ase-modal-footer">
        <div className="ase-footer-hint">
          <span>Changes apply immediately</span>
        </div>
        <button type="button" className="ase-primary-btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
};
