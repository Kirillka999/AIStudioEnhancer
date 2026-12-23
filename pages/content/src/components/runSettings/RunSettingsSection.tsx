import type React from 'react';
import { useState } from 'react';
import { useUIStore } from '../../stores/ui.store';
import { McpStatus } from './McpStatus';
import { SlideSwitch } from './SlideSwitch';
import { DiagnosticsRow } from './DiagnosticsRow';

interface RunSettingsSectionProps {
  onOpenMcpModal: () => void;
  onOpenSttModal: () => void;
  onOpenSettingsModal: () => void;
}

const COLLAPSE_STORAGE_KEY = 'aiStudioEnhancer.runSettingsCollapsed';

function loadCollapsedState(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

const SettingRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="ase-setting-row">
    <div className="ase-setting-label-wrap">
      <p className="ase-setting-label">{label}</p>
    </div>
    <div className="ase-setting-actions">{children}</div>
  </div>
);

const ToggleRow: React.FC<{ label: string; checked: boolean; onChange: (next: boolean) => void }> = props => (
  <SettingRow label={props.label}>
    <SlideSwitch checked={props.checked} ariaLabel={`Toggle ${props.label}`} onChange={props.onChange} />
  </SettingRow>
);

const EditButton: React.FC<{ label: string; muted?: boolean; onClick: () => void }> = ({ label, muted, onClick }) => (
  <button
    type="button"
    className={`ase-edit-btn${muted ? ' ase-edit-btn--muted' : ''}`}
    aria-label={label}
    onClick={onClick}>
    Edit
  </button>
);

export const RunSettingsSection: React.FC<RunSettingsSectionProps> = ({
  onOpenMcpModal,
  onOpenSttModal,
  onOpenSettingsModal,
}) => {
  const ui = useUIStore();
  const [collapsed, setCollapsed] = useState<boolean>(loadCollapsedState);

  const toggleCollapsed = () => {
    setCollapsed(prev => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSE_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  return (
    <>
      <div
        className="ase-group-header"
        role="button"
        tabIndex={0}
        aria-expanded={!collapsed}
        onClick={toggleCollapsed}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleCollapsed();
          }
        }}>
        <div className="ase-group-header-inner">
          <p className="ase-group-title">AIStudioEnhancer</p>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Expand or collapse AIStudioEnhancer"
            className={`ase-expand-icon${collapsed ? ' collapsed' : ''}`}>
            <span className="material-symbols-outlined notranslate" aria-hidden="true">
              expand_more
            </span>
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <SettingRow label="MCP">
            <McpStatus muted={!ui.mcpEnabled} />
            <EditButton label="Edit MCP servers and tools" muted={!ui.mcpEnabled} onClick={onOpenMcpModal} />
            <SlideSwitch
              checked={ui.mcpEnabled}
              ariaLabel="Toggle MCP"
              onChange={next => ui.setMCPEnabled(next, 'run-settings-toggle')}
            />
          </SettingRow>
          <ToggleRow label="Message queuing" checked={ui.messageQueuesEnabled} onChange={ui.setMessageQueuesEnabled} />
          <ToggleRow label="Block A/B tests" checked={ui.blockAbTestsEnabled} onChange={ui.setBlockAbTestsEnabled} />
          <ToggleRow
            label="Block winter effects"
            checked={ui.blockWinterEffectsEnabled}
            onChange={ui.setBlockWinterEffectsEnabled}
          />
          <ToggleRow
            label="Better message buttons"
            checked={ui.betterMessageButtonsEnabled}
            onChange={ui.setBetterMessageButtonsEnabled}
          />
          <ToggleRow
            label="Retry internal errors"
            checked={ui.retryInternalErrorsEnabled}
            onChange={ui.setRetryInternalErrorsEnabled}
          />
          <ToggleRow
            label="Quote selection"
            checked={ui.quoteSelectionEnabled}
            onChange={ui.setQuoteSelectionEnabled}
          />
          <ToggleRow label="Type anywhere" checked={ui.typeAnywhereEnabled} onChange={ui.setTypeAnywhereEnabled} />
          <SettingRow label="Custom STT">
            <EditButton label="Edit Custom STT settings" muted={!ui.customSttEnabled} onClick={onOpenSttModal} />
            <SlideSwitch
              checked={ui.customSttEnabled}
              ariaLabel="Toggle Custom STT"
              onChange={next => {
                ui.setCustomSttEnabled(next);
                if (next && !ui.customSttServerUrl.trim()) onOpenSttModal();
              }}
            />
          </SettingRow>
          <SettingRow label="Settings">
            <EditButton label="Open AIStudioEnhancer settings" onClick={onOpenSettingsModal} />
          </SettingRow>

          {/* Full diagnostics live in Settings; here only a failing check is surfaced. */}
          <DiagnosticsRow onlyWhenFailing />
        </>
      )}
    </>
  );
};
