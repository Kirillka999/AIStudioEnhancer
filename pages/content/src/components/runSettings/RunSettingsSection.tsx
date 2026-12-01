import type React from 'react';
import { useState } from 'react';
import { useMCPState } from '../../hooks';
import { useUIStore } from '../../stores/ui.store';
import { SlideSwitch } from './SlideSwitch';

interface RunSettingsSectionProps {
  onOpenEditModal: () => void;
}

const COLLAPSE_STORAGE_KEY = 'aiStudioEnhancer.runSettingsCollapsed';

function loadCollapsedState(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export const RunSettingsSection: React.FC<RunSettingsSectionProps> = ({ onOpenEditModal }) => {
  const { mcpEnabled, setMCPEnabled } = useMCPState();
  const messageQueuesEnabled = useUIStore(s => s.messageQueuesEnabled);
  const setMessageQueuesEnabled = useUIStore(s => s.setMessageQueuesEnabled);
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
              <button
                type="button"
                className={`ase-edit-btn${mcpEnabled ? '' : ' ase-edit-btn--muted'}`}
                aria-label="Edit MCP servers and tools"
                onClick={onOpenEditModal}>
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
        </>
      )}
    </>
  );
};
