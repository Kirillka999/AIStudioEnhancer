export const RUN_SETTINGS_STYLE_ID = 'aistudio-enhancer-ui-styles';

export const RUN_SETTINGS_CSS = `
/* ==========================================================================
   AIStudioEnhancer — Native Google AI Studio Run Settings Section & Modal
   Uses AI Studio's v3 light-dark() design tokens for seamless light/dark UX.
   ========================================================================== */

#aistudio-enhancer-run-settings.ase-field-group {
  display: block;
  border-top: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
  margin-top: 8px;
  padding-top: 8px;
  padding-bottom: 12px;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  box-sizing: border-box;
}

#aistudio-enhancer-run-settings *,
#aistudio-enhancer-modal-root * {
  box-sizing: border-box;
}

.ase-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: 36px;
  margin: 4px 0;
  cursor: pointer;
  user-select: none;
}

.ase-group-header-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 32px;
  gap: 4px;
}

.ase-group-title {
  margin: 0;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
}

.ase-expand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  cursor: pointer;
  transition: background-color 150ms ease;
}

.ase-expand-icon:hover {
  background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.055), #323232));
}

.ase-expand-icon .material-symbols-outlined {
  font-size: 20px;
  line-height: 1;
  transform: rotate(180deg);
  transition: transform 180ms cubic-bezier(0.4, 0, 0.2, 1);
}

.ase-expand-icon.collapsed .material-symbols-outlined {
  transform: rotate(0deg);
}

.ase-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: 32px;
  margin: 12px 0;
}

.ase-setting-label-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.ase-setting-label {
  margin: 0;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 14px;
  font-weight: 400;
  line-height: 21px;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ase-diag-status {
  margin: 0;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12px;
  line-height: 16px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
}

.ase-diag-status--problem {
  color: var(--color-v3-accent-3, #d73a49);
}

.ase-mcp-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
}

.ase-mcp-status--muted {
  opacity: 0.5;
}

.ase-setting-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.ase-edit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0 12px;
  margin: 0;
  border: 1px solid transparent;
  border-radius: 12px;
  background: transparent;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.ase-edit-btn--muted {
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.56), #8c8c8c));
}

.ase-edit-btn:hover {
  background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.055), #323232));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-edit-btn:focus-visible {
  outline: 2px solid var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  outline-offset: 1px;
}

/* Native AI Studio v3 Slide Toggle (34x20 track, 14x14 handle) */
.ase-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 34px;
  height: 20px;
  padding: 0;
  margin: 0;
  border-radius: 9999px;
  background-color: transparent;
  border: 1.5px solid light-dark(rgba(28, 28, 28, 0.24), rgba(255, 255, 255, 0.28));
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 160ms cubic-bezier(0.4, 0, 0.2, 1),
              border-color 160ms cubic-bezier(0.4, 0, 0.2, 1);
}

.ase-switch:focus-visible {
  outline: 2px solid light-dark(#1a73e8, #8ab4f8);
  outline-offset: 2px;
}

.ase-switch[aria-checked="true"] {
  background-color: light-dark(#1c1c1c, #e3e3e3);
  border-color: light-dark(#1c1c1c, #e3e3e3);
}

.ase-switch--indeterminate {
  background-color: light-dark(#5f6368, #8e918f);
  border-color: light-dark(#5f6368, #8e918f);
}

.ase-switch--sm {
  width: 30px;
  height: 18px;
}

.ase-switch__handle {
  position: absolute;
  left: 2px;
  top: 50%;
  transform: translateY(-50%);
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background-color: light-dark(#5f6368, #9aa0a6);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 160ms cubic-bezier(0.4, 0, 0.2, 1),
              background-color 160ms cubic-bezier(0.4, 0, 0.2, 1);
}

.ase-switch[aria-checked="true"] .ase-switch__handle {
  transform: translate(13px, -50%);
  background-color: light-dark(#ffffff, #1c1c1c);
}

.ase-switch--indeterminate .ase-switch__handle {
  transform: translate(6.5px, -50%);
  background-color: light-dark(#ffffff, #1c1c1c);
}

.ase-switch--sm .ase-switch__handle {
  width: 12px;
  height: 12px;
}

.ase-switch--sm[aria-checked="true"] .ase-switch__handle {
  transform: translate(11px, -50%);
}

.ase-switch--sm.ase-switch--indeterminate .ase-switch__handle {
  transform: translate(5.5px, -50%);
}

/* ==========================================================================
   Modal Dialog (AI Studio Material 3 Styling)
   ========================================================================== */

#aistudio-enhancer-modal-root {
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
}

.ase-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  background-color: var(--color-v3-overlay-background, light-dark(rgba(255, 255, 255, 0.6), rgba(0, 0, 0, 0.55)));
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  animation: ase-fade-in 130ms cubic-bezier(0.2, 0, 0, 1);
}

@keyframes ase-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes ase-dialog-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.ase-modal-surface {
  width: min(640px, calc(100vw - 32px));
  max-height: min(82vh, 740px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 20px;
  background-color: var(--color-v3-surface-container, light-dark(#ffffff, #1f1f1f));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  border: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.08), #2d2d2d));
  box-shadow: 0 24px 48px -12px rgba(0, 0, 0, 0.28), 0 8px 20px -6px rgba(0, 0, 0, 0.14);
  animation: ase-dialog-in 150ms cubic-bezier(0.2, 0, 0, 1);
}

.ase-modal-surface--compact {
  width: min(500px, calc(100vw - 32px));
}

.ase-form-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ase-form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ase-form-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-input--full {
  width: 100%;
  height: 38px;
  padding: 0 12px;
}

.ase-input--mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.ase-input--with-icon-right {
  padding-right: 38px;
}

.ase-input-with-action {
  position: relative;
  display: flex;
  align-items: center;
}

.ase-input-trailing-btn {
  position: absolute;
  right: 4px;
  width: 30px;
  height: 30px;
}

.ase-form-help {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.64), #8c8c8c));
  word-break: break-word;
}

.ase-inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background-color: var(--color-v3-surface-container-high, light-dark(#f2f2f2, #2a2a2a));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ase-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px 24px;
  border-bottom: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
  flex-shrink: 0;
}

.ase-modal-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ase-modal-title {
  margin: 0;
  font-size: 18px;
  font-weight: 500;
  line-height: 24px;
  letter-spacing: -0.01em;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 9999px;
  font-size: 12px;
  font-weight: 500;
  background-color: var(--color-v3-surface-container-high, light-dark(#f7f7f7, #252525));
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
  border: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #2d2d2d));
  white-space: nowrap;
}

.ase-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.ase-status-dot--connected {
  background-color: #1e8e3e;
}

.ase-status-dot--reconnecting {
  background-color: #f9ab00;
}

.ase-status-dot--disconnected {
  background-color: var(--color-v3-text-var, light-dark(#80868b, #8c8c8c));
}

.ase-status-dot--error {
  background-color: var(--color-error, light-dark(#ba1a1a, #ffb4ab));
}

.ase-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 150ms ease, color 150ms ease;
}

.ase-icon-btn:hover:not(:disabled) {
  background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.055), #323232));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-icon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ase-icon-btn .material-symbols-outlined {
  font-size: 20px;
  line-height: 1;
}

@keyframes ase-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.ase-spin {
  animation: ase-spin 900ms linear infinite;
}

/* Connection bar */
.ase-connection-bar {
  padding: 12px 24px;
  background-color: var(--color-v3-surface, light-dark(#fcfcfc, #191919));
  border-bottom: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
  flex-shrink: 0;
}

.ase-connection-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ase-connection-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.ase-endpoint-uri {
  font-size: 13px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ase-transport-chip {
  font-size: 11px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  padding: 2px 7px;
  border-radius: 6px;
  background-color: var(--color-v3-surface-container-high, light-dark(#f0f0f0, #2a2a2a));
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #9aa0a6));
  flex-shrink: 0;
}

.ase-connection-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.ase-text-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #9aa0a6));
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.ase-text-btn:hover:not(:disabled) {
  background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.055), #323232));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-text-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.ase-text-btn .material-symbols-outlined {
  font-size: 16px;
  line-height: 1;
}

.ase-connection-error {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--color-error, light-dark(#ba1a1a, #ffb4ab));
  background-color: light-dark(rgba(186, 26, 26, 0.06), rgba(255, 180, 171, 0.1));
}

.ase-command {
  margin-top: 10px;
}

.ase-command-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
}

.ase-command-text {
  display: block;
  margin-top: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: text;
  background-color: var(--color-v3-surface-container-high, light-dark(#f2f2f2, #2a2a2a));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-segmented {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  margin-bottom: 10px;
  border-radius: 10px;
  background-color: var(--color-v3-surface-container-high, light-dark(#f2f2f2, #2a2a2a));
}

.ase-segmented-btn {
  height: 28px;
  padding: 0 14px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #9aa0a6));
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.ase-segmented-btn[aria-checked="true"] {
  background-color: light-dark(#ffffff, #444444);
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-segmented-btn:focus-visible {
  outline: 2px solid var(--color-v3-outline-accent, currentColor);
}

.ase-relay-servers {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 18px;
}

.ase-relay-server,
.ase-relay-form {
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.08), #2d2d2d));
  background-color: var(--color-v3-surface, light-dark(#fcfcfc, #191919));
}

.ase-relay-server {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ase-relay-server-info {
  flex: 1;
  min-width: 0;
}

.ase-relay-server-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ase-relay-server-url {
  margin-top: 2px;
  font-size: 12px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ase-relay-error,
.ase-relay-delete {
  color: var(--color-error, light-dark(#ba1a1a, #ffb4ab));
}

.ase-relay-error {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.4;
}

.ase-relay-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ase-relay-form-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ase-relay-form-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ase-relay-name-input {
  width: 140px;
  box-sizing: border-box;
}

.ase-relay-grow {
  flex: 1;
  min-width: 0;
}

.ase-endpoint-form {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ase-input,
.ase-select {
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--color-v3-outline, light-dark(rgba(28, 28, 28, 0.17), #383838));
  background-color: var(--color-v3-surface-container, light-dark(#ffffff, #1f1f1f));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 13px;
  outline: none;
  transition: border-color 150ms ease;
}

.ase-input:focus,
.ase-select:focus {
  border-color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-endpoint-form .ase-input {
  flex: 1 1 220px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

/* Modal Body */
.ase-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 24px 20px;
}

.ase-toolbar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 14px;
}

.ase-search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.ase-search-icon {
  position: absolute;
  left: 11px;
  font-size: 18px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.56), #8c8c8c));
  pointer-events: none;
}

.ase-search-input {
  width: 100%;
  height: 36px;
  padding: 0 34px 0 36px;
  border-radius: 10px;
  border: 1px solid var(--color-v3-outline, light-dark(rgba(28, 28, 28, 0.14), #333));
  background-color: var(--color-v3-surface, light-dark(#fcfcfc, #191919));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 13px;
  outline: none;
  transition: border-color 150ms ease, background-color 150ms ease;
}

.ase-search-input::placeholder {
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.5), #787878));
}

.ase-search-input:focus {
  border-color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  background-color: var(--color-v3-surface-container, light-dark(#ffffff, #1f1f1f));
}

.ase-search-clear {
  position: absolute;
  right: 4px;
  width: 26px;
  height: 26px;
}

.ase-summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
}

.ase-summary-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

/* Server groups & tools */
.ase-server-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ase-server-card {
  border-radius: 12px;
  border: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.08), #2d2d2d));
  background-color: var(--color-v3-surface, light-dark(#fcfcfc, #191919));
  overflow: hidden;
}

.ase-server-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease;
}

.ase-server-header:hover {
  background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.04), #262626));
}

.ase-server-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.ase-chevron {
  font-size: 18px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.56), #8c8c8c));
  transition: transform 160ms ease;
  flex-shrink: 0;
}

.ase-chevron--expanded {
  transform: rotate(90deg);
}

.ase-server-name {
  font-size: 14px;
  font-weight: 500;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ase-server-count {
  font-size: 12px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.6), #8c8c8c));
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.ase-tool-list {
  border-top: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
  background-color: var(--color-v3-surface-container, light-dark(#ffffff, #1f1f1f));
}

.ase-tool-item {
  border-bottom: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
}

.ase-tool-item:last-child {
  border-bottom: none;
}

.ase-tool-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px 10px 16px;
  cursor: pointer;
  transition: background-color 120ms ease;
}

.ase-tool-row:hover {
  background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.035), #282828));
}

.ase-tool-info {
  min-width: 0;
  flex: 1;
}

.ase-tool-name {
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ase-tool-item--disabled .ase-tool-name {
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.45), #6f6f6f));
}

.ase-tool-desc {
  margin-top: 2px;
  font-size: 12px;
  line-height: 16px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.64), #8c8c8c));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ase-tool-item--disabled .ase-tool-desc {
  opacity: 0.65;
}

.ase-tool-details {
  padding: 10px 16px 12px;
  background-color: var(--color-v3-surface-container-high, light-dark(#f7f7f7, #252525));
  border-top: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
}

.ase-tool-details-desc {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  white-space: pre-wrap;
}

.ase-schema-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.56), #8c8c8c));
  margin-bottom: 5px;
}

.ase-schema-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  max-height: 190px;
  overflow: auto;
  font-size: 11px;
  line-height: 1.45;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  background-color: var(--color-v3-surface-container, light-dark(#ffffff, #1b1b1b));
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  border: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.08), #2d2d2d));
  white-space: pre-wrap;
  word-break: break-word;
}

/* Empty state */
.ase-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 36px 20px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.64), #8c8c8c));
}

.ase-empty-state .material-symbols-outlined {
  font-size: 32px;
  opacity: 0.55;
  margin-bottom: 10px;
}

.ase-empty-title {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-empty-subtitle {
  margin: 0;
  font-size: 12px;
  max-width: 340px;
  line-height: 1.45;
}

/* Modal Footer */
.ase-settings-section-title {
  margin: 4px 0 8px;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.68), #8c8c8c));
}

.ase-settings-section-title:not(:first-child) {
  margin-top: 20px;
}

.ase-settings-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 0;
}

.ase-settings-field-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ase-settings-field-text .ase-form-help {
  margin: 0;
}

.ase-settings-field-control {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 13px;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
}

.ase-settings-field-control .ase-input {
  width: 76px;
  text-align: right;
}

.ase-modal-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 24px 16px;
  border-top: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
  flex-shrink: 0;
}

.ase-footer-hint {
  font-size: 12px;
  color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.64), #8c8c8c));
  display: flex;
  align-items: center;
  gap: 6px;
}

.ase-primary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 34px;
  padding: 0 18px;
  border: none;
  border-radius: 17px;
  background-color: var(--color-v3-text, light-dark(#1c1c1c, #e3e3e3));
  color: var(--color-v3-surface-container, light-dark(#ffffff, #1c1c1c));
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: opacity 150ms ease;
}

.ase-primary-btn:hover:not(:disabled) {
  opacity: 0.88;
}

.ase-primary-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ase-secondary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--color-v3-outline, light-dark(rgba(28, 28, 28, 0.17), #383838));
  border-radius: 17px;
  background: transparent;
  color: var(--color-v3-text, light-dark(#1c1c1c, #d4d4d4));
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 150ms ease;
}

.ase-secondary-btn:hover:not(:disabled) {
  background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.055), #323232));
}
`;

export function injectRunSettingsStyles(): void {
  let styleEl = document.getElementById(RUN_SETTINGS_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = RUN_SETTINGS_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  if (styleEl.textContent !== RUN_SETTINGS_CSS) {
    styleEl.textContent = RUN_SETTINGS_CSS;
  }
}

export function removeRunSettingsStyles(): void {
  document.getElementById(RUN_SETTINGS_STYLE_ID)?.remove();
}
