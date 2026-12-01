import type React from 'react';
import { useState, useEffect, useMemo } from 'react';
import { useUIStore } from '../../stores/ui.store';
import { buildSttWebSocketUrl } from '../../services/custom-stt.service';

interface CustomSttModalProps {
  open: boolean;
  onClose: () => void;
}

export const CustomSttModal: React.FC<CustomSttModalProps> = ({ open, onClose }) => {
  const customSttEnabled = useUIStore(s => s.customSttEnabled);
  const storedUrl = useUIStore(s => s.customSttServerUrl);
  const storedApiKey = useUIStore(s => s.customSttApiKey);
  const setCustomSttEnabled = useUIStore(s => s.setCustomSttEnabled);
  const setCustomSttConfig = useUIStore(s => s.setCustomSttConfig);

  const [serverUrl, setServerUrl] = useState(storedUrl);
  const [apiKey, setApiKey] = useState(storedApiKey);
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setServerUrl(storedUrl);
    setApiKey(storedApiKey);
    setShowKey(false);
    setError(null);
  }, [open, storedUrl, storedApiKey]);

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

  const previewWsUrl = useMemo(() => {
    const trimmed = serverUrl.trim();
    if (!trimmed) return null;
    // Preview without exposing the API key in plain text
    return buildSttWebSocketUrl(trimmed, '');
  }, [serverUrl]);

  if (!open) return null;

  const isConfigured = Boolean(storedUrl.trim());

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = serverUrl.trim();
    const trimmedKey = apiKey.trim();

    if (trimmedUrl && !buildSttWebSocketUrl(trimmedUrl, trimmedKey)) {
      setError('Enter a valid HTTP(S) or WS(S) server URL.');
      return;
    }

    setError(null);
    setCustomSttConfig({ serverUrl: trimmedUrl, apiKey: trimmedKey });
    onClose();
  };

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
        aria-labelledby="ase-stt-modal-title"
        onMouseDown={e => e.stopPropagation()}>
        {/* Header */}
        <div className="ase-modal-header">
          <div className="ase-modal-title-group">
            <h2 id="ase-stt-modal-title" className="ase-modal-title">
              Custom STT
            </h2>
            <span className="ase-status-pill">
              <span
                className={`ase-status-dot ${isConfigured ? 'ase-status-dot--connected' : 'ase-status-dot--disconnected'}`}
              />
              {isConfigured ? 'Configured' : 'Not configured'}
            </span>
          </div>
          <button
            type="button"
            className="ase-icon-btn"
            aria-label="Close Custom STT settings"
            onClick={onClose}>
            <span className="material-symbols-outlined notranslate" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit}>
          <div className="ase-modal-body">
            <div className="ase-form-stack">
              <div className="ase-form-field">
                <label htmlFor="ase-stt-url" className="ase-form-label">
                  Server URL
                </label>
                <input
                  id="ase-stt-url"
                  type="text"
                  className="ase-input ase-input--full ase-input--mono"
                  placeholder="https://utils.example.com"
                  value={serverUrl}
                  onChange={e => {
                    setServerUrl(e.target.value);
                    if (error) setError(null);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="ase-form-help">
                  {previewWsUrl ? (
                    <>
                      WebSocket endpoint: <code className="ase-inline-code">{previewWsUrl}</code>
                    </>
                  ) : (
                    'HTTP(S) or WS(S) backend URL. Appends /ws/transcribe automatically if no path is given.'
                  )}
                </p>
              </div>

              <div className="ase-form-field">
                <label htmlFor="ase-stt-key" className="ase-form-label">
                  API key
                </label>
                <div className="ase-input-with-action">
                  <input
                    id="ase-stt-key"
                    type={showKey ? 'text' : 'password'}
                    className="ase-input ase-input--full ase-input--mono ase-input--with-icon-right"
                    placeholder="Enter API key"
                    value={apiKey}
                    onChange={e => setApiKey(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="ase-icon-btn ase-input-trailing-btn"
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    onClick={() => setShowKey(v => !v)}>
                    <span className="material-symbols-outlined notranslate" aria-hidden="true">
                      {showKey ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
                <p className="ase-form-help">
                  Sent as the <code className="ase-inline-code">api_key</code> query parameter on connect.
                </p>
              </div>

              {error && <div className="ase-connection-error">{error}</div>}
            </div>
          </div>

          {/* Footer */}
          <div className="ase-modal-footer">
            <div className="ase-footer-hint">
              {customSttEnabled ? (
                <span>Replaces AI Studio&apos;s mic button</span>
              ) : (
                <>
                  <span>Custom STT is off.</span>
                  <button
                    type="button"
                    className="ase-text-btn"
                    onClick={() => setCustomSttEnabled(true)}>
                    Enable
                  </button>
                </>
              )}
            </div>
            <div className="ase-footer-actions">
              <button type="button" className="ase-secondary-btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="ase-primary-btn">
                Save
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
