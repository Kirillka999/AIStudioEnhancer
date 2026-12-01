import type React from 'react';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useConnectionStatus, useServerConfig, useAvailableTools, useToolEnablement, useMCPState } from '../../hooks';
import { mcpClient } from '../../core/mcp-client';
import { META_TOOLS } from '../../core/metaTools';
import type { ConnectionType, Tool } from '../../types/stores';
import { SlideSwitch } from './SlideSwitch';

interface ExtendedTool extends Tool {
  displayName: string;
  serverName: string;
}

interface McpSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

const TRANSPORT_LABELS: Record<ConnectionType, string> = {
  sse: 'SSE',
  'streamable-http': 'Streamable HTTP',
  websocket: 'WebSocket',
};

function formatSchema(tool: Tool): string {
  try {
    const raw = tool.input_schema || tool.schema;
    if (!raw) return 'No schema available';
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return JSON.stringify(obj, null, 2);
  } catch {
    return typeof tool.schema === 'string' ? tool.schema : 'Invalid schema format';
  }
}

export const McpSettingsModal: React.FC<McpSettingsModalProps> = ({ open, onClose }) => {
  const { status, isConnected, isReconnecting, error: connectionError } = useConnectionStatus();
  const { config: serverConfig } = useServerConfig();
  const { tools: availableTools } = useAvailableTools();
  const {
    enabledTools,
    enableTool,
    disableTool,
    enableAllTools,
    disableAllTools,
    isToolEnabled,
    loadToolEnablementState,
  } = useToolEnablement();
  const { mcpEnabled, setMCPEnabled } = useMCPState();

  const [searchTerm, setSearchTerm] = useState('');
  const [expandedServers, setExpandedServers] = useState<Set<string> | null>(null);
  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set());
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isEditingEndpoint, setIsEditingEndpoint] = useState(false);
  const [draftUri, setDraftUri] = useState(serverConfig.uri || '');
  const [draftType, setDraftType] = useState<ConnectionType>(serverConfig.connectionType || 'sse');
  const [isSavingEndpoint, setIsSavingEndpoint] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!isEditingEndpoint) {
      setDraftUri(serverConfig.uri || '');
      setDraftType(serverConfig.connectionType || 'sse');
    }
  }, [serverConfig.uri, serverConfig.connectionType, isEditingEndpoint]);

  // Refresh status & tool enablement when modal opens
  useEffect(() => {
    if (!open) return;
    setActionError(null);
    if (availableTools.length > 0) {
      loadToolEnablementState();
    }
    if (mcpClient.isReady()) {
      mcpClient.forceConnectionStatusCheck().catch(() => {});
    }
  }, [open, availableTools.length, loadToolEnablementState]);

  // Close on Escape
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

  const groupedServers = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    const groups: Record<string, ExtendedTool[]> = {};

    for (const tool of availableTools) {
      let serverName: string;
      let displayName: string;
      const dotIdx = tool.name.indexOf('.');
      if (META_TOOLS.has(tool.name)) {
        serverName = 'Discovery';
        displayName = tool.name;
      } else if (dotIdx > 0) {
        serverName = tool.name.substring(0, dotIdx);
        displayName = tool.name.substring(dotIdx + 1);
      } else {
        serverName = 'Default server';
        displayName = tool.name;
      }

      if (query) {
        const hay = `${serverName} ${displayName} ${tool.name} ${tool.description || ''}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }

      (groups[serverName] ||= []).push({
        ...tool,
        serverName,
        displayName,
      });
    }

    return Object.entries(groups)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, tools]) => ({
        name,
        tools: tools.sort((a, b) => a.displayName.localeCompare(b.displayName)),
      }));
  }, [availableTools, searchTerm]);

  // Expand all servers by default on initial open when there are few servers
  useEffect(() => {
    if (!open) return;
    if (expandedServers === null && groupedServers.length > 0) {
      if (groupedServers.length <= 4) {
        setExpandedServers(new Set(groupedServers.map(s => s.name)));
      } else {
        setExpandedServers(new Set([groupedServers[0].name]));
      }
    }
  }, [open, groupedServers, expandedServers]);

  const totalCount = availableTools.length;
  const enabledCount = useMemo(
    () => availableTools.filter(t => enabledTools.has(t.name)).length,
    [availableTools, enabledTools],
  );

  const toggleServerExpand = useCallback((serverName: string) => {
    setExpandedServers(prev => {
      const next = new Set(prev ?? []);
      if (next.has(serverName)) next.delete(serverName);
      else next.add(serverName);
      return next;
    });
  }, []);

  const toggleToolExpand = useCallback((toolName: string) => {
    setExpandedTools(prev => {
      const next = new Set(prev);
      if (next.has(toolName)) next.delete(toolName);
      else next.add(toolName);
      return next;
    });
  }, []);

  const handleToggleServerTools = useCallback(
    (tools: ExtendedTool[], enable: boolean) => {
      for (const tool of tools) {
        if (enable) enableTool(tool.name);
        else disableTool(tool.name);
      }
    },
    [enableTool, disableTool],
  );

  const handleRefresh = useCallback(async () => {
    setActionError(null);
    setIsRefreshing(true);
    try {
      if (!isConnected) {
        await mcpClient.forceReconnect();
      } else {
        await mcpClient.getAvailableTools(true);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRefreshing(false);
    }
  }, [isConnected]);

  const handleSaveEndpoint = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = draftUri.trim();
      if (!trimmed) return;
      setActionError(null);
      setIsSavingEndpoint(true);
      try {
        await mcpClient.updateServerConfig({ uri: trimmed, connectionType: draftType });
        await mcpClient.forceReconnect();
        setIsEditingEndpoint(false);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsSavingEndpoint(false);
      }
    },
    [draftUri, draftType],
  );

  if (!open) return null;

  const statusLabel =
    isReconnecting || status === 'connecting'
      ? 'Connecting…'
      : isConnected
        ? 'Connected'
        : status === 'error'
          ? 'Error'
          : 'Disconnected';

  const statusDotClass =
    isReconnecting || status === 'connecting'
      ? 'ase-status-dot--reconnecting'
      : isConnected
        ? 'ase-status-dot--connected'
        : status === 'error'
          ? 'ase-status-dot--error'
          : 'ase-status-dot--disconnected';

  const displayError = actionError || (!isConnected ? connectionError : null);

  return (
    <div
      className="ase-modal-backdrop"
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={e => e.stopPropagation()}>
      <div
        className="ase-modal-surface"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ase-modal-title"
        onMouseDown={e => e.stopPropagation()}>
        {/* Header */}
        <div className="ase-modal-header">
          <div className="ase-modal-title-group">
            <h2 id="ase-modal-title" className="ase-modal-title">
              MCP servers &amp; tools
            </h2>
            <span className="ase-status-pill">
              <span className={`ase-status-dot ${statusDotClass}`} />
              {statusLabel}
            </span>
          </div>
          <button
            type="button"
            className="ase-icon-btn"
            aria-label="Close MCP settings"
            onClick={onClose}>
            <span className="material-symbols-outlined notranslate" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {/* Connected Proxy / Endpoint Strip */}
        <div className="ase-connection-bar">
          <div className="ase-connection-row">
            <div className="ase-connection-meta">
              <span className="ase-transport-chip">
                {TRANSPORT_LABELS[serverConfig.connectionType] || serverConfig.connectionType}
              </span>
              <span className="ase-endpoint-uri" title={serverConfig.uri}>
                {serverConfig.uri || 'No server configured'}
              </span>
            </div>
            <div className="ase-connection-actions">
              <button
                type="button"
                className="ase-text-btn"
                onClick={handleRefresh}
                disabled={isRefreshing || isReconnecting}
                title={isConnected ? 'Refresh tools' : 'Reconnect to server'}>
                <span
                  className={`material-symbols-outlined notranslate${isRefreshing || isReconnecting ? ' ase-spin' : ''}`}
                  aria-hidden="true">
                  refresh
                </span>
                {isConnected ? 'Refresh' : 'Reconnect'}
              </button>
              <button
                type="button"
                className="ase-text-btn"
                onClick={() => setIsEditingEndpoint(v => !v)}
                aria-expanded={isEditingEndpoint}>
                <span className="material-symbols-outlined notranslate" aria-hidden="true">
                  tune
                </span>
                {isEditingEndpoint ? 'Cancel' : 'Server'}
              </button>
            </div>
          </div>

          {isEditingEndpoint && (
            <form className="ase-endpoint-form" onSubmit={handleSaveEndpoint}>
              <input
                type="text"
                className="ase-input"
                value={draftUri}
                onChange={e => setDraftUri(e.target.value)}
                placeholder="http://localhost:3006/sse"
                aria-label="MCP server URL"
              />
              <select
                className="ase-select"
                value={draftType}
                onChange={e => setDraftType(e.target.value as ConnectionType)}
                aria-label="MCP transport type">
                <option value="sse">SSE</option>
                <option value="streamable-http">Streamable HTTP</option>
                <option value="websocket">WebSocket</option>
              </select>
              <button type="submit" className="ase-primary-btn" disabled={isSavingEndpoint || !draftUri.trim()}>
                {isSavingEndpoint ? 'Connecting…' : 'Save'}
              </button>
            </form>
          )}

          {displayError && <div className="ase-connection-error">{displayError}</div>}
        </div>

        {/* Scrollable Server & Tool List */}
        <div className="ase-modal-body">
          <div className="ase-toolbar">
            <div className="ase-search-box">
              <span className="material-symbols-outlined notranslate ase-search-icon" aria-hidden="true">
                search
              </span>
              <input
                type="text"
                className="ase-search-input"
                placeholder="Search servers or tools..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                aria-label="Search servers or tools"
              />
              {searchTerm && (
                <button
                  type="button"
                  className="ase-icon-btn ase-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchTerm('')}>
                  <span className="material-symbols-outlined notranslate" aria-hidden="true">
                    close
                  </span>
                </button>
              )}
            </div>

            <div className="ase-summary-row">
              <span>
                {enabledCount} of {totalCount} {totalCount === 1 ? 'tool' : 'tools'} enabled
                {groupedServers.length > 0 && !searchTerm
                  ? ` · ${groupedServers.length} ${groupedServers.length === 1 ? 'server' : 'servers'}`
                  : ''}
              </span>
              <div className="ase-summary-actions">
                <button
                  type="button"
                  className="ase-text-btn"
                  onClick={enableAllTools}
                  disabled={totalCount === 0 || enabledCount === totalCount}>
                  Enable all
                </button>
                <button
                  type="button"
                  className="ase-text-btn"
                  onClick={disableAllTools}
                  disabled={totalCount === 0 || enabledCount === 0}>
                  Disable all
                </button>
              </div>
            </div>
          </div>

          {groupedServers.length === 0 ? (
            <div className="ase-empty-state">
              <span className="material-symbols-outlined notranslate" aria-hidden="true">
                {searchTerm ? 'search_off' : 'dns'}
              </span>
              <p className="ase-empty-title">
                {searchTerm
                  ? 'No matching tools'
                  : isConnected
                    ? 'No tools exposed by server'
                    : 'No MCP server connected'}
              </p>
              <p className="ase-empty-subtitle">
                {searchTerm
                  ? 'Try a different server or tool name.'
                  : isConnected
                    ? 'Connected to the proxy, but no tools were returned. Try refreshing.'
                    : 'Start your local MCP proxy or update the server URL above, then click Reconnect.'}
              </p>
            </div>
          ) : (
            <div className="ase-server-list">
              {groupedServers.map(({ name: serverName, tools }) => {
                const serverEnabledCount = tools.filter(t => isToolEnabled(t.name)).length;
                const allEnabled = serverEnabledCount === tools.length;
                const partiallyEnabled = serverEnabledCount > 0 && serverEnabledCount < tools.length;
                const isExpanded = searchTerm.trim() !== '' || (expandedServers?.has(serverName) ?? false);

                return (
                  <div key={serverName} className="ase-server-card">
                    <div
                      className="ase-server-header"
                      onClick={() => toggleServerExpand(serverName)}>
                      <div className="ase-server-header-left">
                        <span
                          className={`material-symbols-outlined notranslate ase-chevron${isExpanded ? ' ase-chevron--expanded' : ''}`}
                          aria-hidden="true">
                          chevron_right
                        </span>
                        <span
                          className={`ase-status-dot ${isConnected ? 'ase-status-dot--connected' : 'ase-status-dot--disconnected'}`}
                        />
                        <span className="ase-server-name" title={serverName}>
                          {serverName}
                        </span>
                        <span className="ase-server-count">
                          {serverEnabledCount}/{tools.length}
                        </span>
                      </div>
                      <SlideSwitch
                        size="sm"
                        checked={allEnabled}
                        indeterminate={partiallyEnabled}
                        ariaLabel={`Toggle all tools for ${serverName}`}
                        onChange={next => handleToggleServerTools(tools, next)}
                      />
                    </div>

                    {isExpanded && (
                      <div className="ase-tool-list">
                        {tools.map(tool => {
                          const enabled = isToolEnabled(tool.name);
                          const expanded = expandedTools.has(tool.name);

                          return (
                            <div
                              key={tool.name}
                              className={`ase-tool-item${enabled ? '' : ' ase-tool-item--disabled'}`}>
                              <div
                                className="ase-tool-row"
                                onClick={() => toggleToolExpand(tool.name)}>
                                <div className="ase-tool-info">
                                  <div className="ase-tool-name" title={tool.name}>
                                    {tool.displayName}
                                  </div>
                                  {tool.description && (
                                    <div className="ase-tool-desc" title={tool.description}>
                                      {tool.description}
                                    </div>
                                  )}
                                </div>
                                <SlideSwitch
                                  size="sm"
                                  checked={enabled}
                                  ariaLabel={`Toggle tool ${tool.name}`}
                                  onChange={next => {
                                    if (next) enableTool(tool.name);
                                    else disableTool(tool.name);
                                  }}
                                />
                              </div>

                              {expanded && (
                                <div className="ase-tool-details">
                                  {tool.description && (
                                    <p className="ase-tool-details-desc">{tool.description}</p>
                                  )}
                                  <div className="ase-schema-label">Input schema</div>
                                  <pre className="ase-schema-pre">{formatSchema(tool)}</pre>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="ase-modal-footer">
          <div className="ase-footer-hint">
            {mcpEnabled ? (
              <span>Synced automatically to System instructions</span>
            ) : (
              <>
                <span>MCP is disabled for this chat.</span>
                <button
                  type="button"
                  className="ase-text-btn"
                  onClick={() => setMCPEnabled(true, 'modal-enable-link')}>
                  Enable MCP
                </button>
              </>
            )}
          </div>
          <button type="button" className="ase-primary-btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
