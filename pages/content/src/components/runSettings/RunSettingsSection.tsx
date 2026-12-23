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

export const RunSettingsSection: React.FC<RunSettingsSectionProps> = ({
  onOpenMcpModal,
  onOpenSttModal,
  onOpenSettingsModal,
}) => {
  const mcpEnabled = useUIStore(s => s.mcpEnabled);
  const setMCPEnabled = useUIStore(s => s.setMCPEnabled);
  const messageQueuesEnabled = useUIStore(s => s.messageQueuesEnabled);
  const setMessageQueuesEnabled = useUIStore(s => s.setMessageQueuesEnabled);
  const blockAbTestsEnabled = useUIStore(s => s.blockAbTestsEnabled);
  const setBlockAbTestsEnabled = useUIStore(s => s.setBlockAbTestsEnabled);
  const blockWinterEffectsEnabled = useUIStore(s => s.blockWinterEffectsEnabled);
  const setBlockWinterEffectsEnabled = useUIStore(s => s.setBlockWinterEffectsEnabled);
  const quoteSelectionEnabled = useUIStore(s => s.quoteSelectionEnabled);
  const setQuoteSelectionEnabled = useUIStore(s => s.setQuoteSelectionEnabled);
  const typeAnywhereEnabled = useUIStore(s => s.typeAnywhereEnabled);
  const setTypeAnywhereEnabled = useUIStore(s => s.setTypeAnywhereEnabled);
  const customSttEnabled = useUIStore(s => s.customSttEnabled);
  const customSttServerUrl = useUIStore(s => s.customSttServerUrl);
  const setCustomSttEnabled = useUIStore(s => s.setCustomSttEnabled);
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
          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">MCP</p>
            </div>
            <div className="ase-setting-actions">
              <McpStatus muted={!mcpEnabled} />
              <button
                type="button"
                className={`ase-edit-btn${mcpEnabled ? '' : ' ase-edit-btn--muted'}`}
                aria-label="Edit MCP servers and tools"
                onClick={onOpenMcpModal}>
                Edit
              </button>
              <SlideSwitch
                checked={mcpEnabled}
                ariaLabel="Toggle MCP"
                onChange={next => setMCPEnabled(next, 'run-settings-toggle')}
              />
            </div>
          </div>

          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">Message queuing</p>
            </div>
            <div className="ase-setting-actions">
              <SlideSwitch
                checked={messageQueuesEnabled}
                ariaLabel="Toggle Message queuing"
                onChange={next => setMessageQueuesEnabled(next)}
              />
            </div>
          </div>

          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">Block A/B tests</p>
            </div>
            <div className="ase-setting-actions">
              <SlideSwitch
                checked={blockAbTestsEnabled}
                ariaLabel="Toggle Block A/B tests"
                onChange={next => setBlockAbTestsEnabled(next)}
              />
            </div>
          </div>

          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">Block winter effects</p>
            </div>
            <div className="ase-setting-actions">
              <SlideSwitch
                checked={blockWinterEffectsEnabled}
                ariaLabel="Toggle Block winter effects"
                onChange={next => setBlockWinterEffectsEnabled(next)}
              />
            </div>
          </div>

          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">Quote selection</p>
            </div>
            <div className="ase-setting-actions">
              <SlideSwitch
                checked={quoteSelectionEnabled}
                ariaLabel="Toggle Quote selection"
                onChange={next => setQuoteSelectionEnabled(next)}
              />
            </div>
          </div>

          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">Type anywhere</p>
            </div>
            <div className="ase-setting-actions">
              <SlideSwitch
                checked={typeAnywhereEnabled}
                ariaLabel="Toggle Type anywhere"
                onChange={next => setTypeAnywhereEnabled(next)}
              />
            </div>
          </div>

          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">Custom STT</p>
            </div>
            <div className="ase-setting-actions">
              <button
                type="button"
                className={`ase-edit-btn${customSttEnabled ? '' : ' ase-edit-btn--muted'}`}
                aria-label="Edit Custom STT settings"
                onClick={onOpenSttModal}>
                Edit
              </button>
              <SlideSwitch
                checked={customSttEnabled}
                ariaLabel="Toggle Custom STT"
                onChange={next => {
                  setCustomSttEnabled(next);
                  if (next && !customSttServerUrl.trim()) {
                    onOpenSttModal();
                  }
                }}
              />
            </div>
          </div>

          <div className="ase-setting-row">
            <div className="ase-setting-label-wrap">
              <p className="ase-setting-label">Settings</p>
            </div>
            <div className="ase-setting-actions">
              <button
                type="button"
                className="ase-edit-btn"
                aria-label="Open AIStudioEnhancer settings"
                onClick={onOpenSettingsModal}>
                Edit
              </button>
            </div>
          </div>

          {/* Full diagnostics live in Settings; here only a failing check is surfaced. */}
          <DiagnosticsRow onlyWhenFailing />
        </>
      )}
    </>
  );
};
