import type React from 'react';
import { useEffect, useState } from 'react';
import { useUIStore } from '../../stores/ui.store';
import { DiagnosticsRow } from './DiagnosticsRow';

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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="ase-modal-backdrop"
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={e => e.stopPropagation()}>
      <div
        className="ase-modal-surface ase-modal-surface--compact"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ase-settings-modal-title"
        onMouseDown={e => e.stopPropagation()}>
        <div className="ase-modal-header">
          <div className="ase-modal-title-group">
            <h2 id="ase-settings-modal-title" className="ase-modal-title">
              Settings
            </h2>
            <span className="ase-status-pill">v{VERSION}</span>
          </div>
          <button type="button" className="ase-icon-btn" aria-label="Close settings" onClick={onClose}>
            <span className="material-symbols-outlined notranslate" aria-hidden="true">
              close
            </span>
          </button>
        </div>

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
      </div>
    </div>
  );
};
