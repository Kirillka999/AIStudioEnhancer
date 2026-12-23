import type React from 'react';
import { useConnectionStore } from '../../stores/connection.store';
import { useToolStore } from '../../stores/tool.store';
import { META_TOOLS } from '../../core/metaTools';

const plural = (count: string, last: number) => `${count} ${last === 1 ? 'server' : 'servers'}`;

/** Connection state, tool source and number of servers in one short line, shown next to the MCP toggle. */
export const McpStatus: React.FC<{ muted: boolean }> = ({ muted }) => {
  const { status, isReconnecting, serverConfig, relayErrors, error } = useConnectionStore();
  const availableTools = useToolStore(s => s.availableTools);

  const isRelay = serverConfig.mode === 'relay';
  let servers: string;
  if (isRelay) {
    const enabled = serverConfig.relay.servers.filter(s => s.enabled);
    const working = enabled.filter(s => !relayErrors[s.name]).length;
    servers = plural(working === enabled.length ? `${working}` : `${working}/${enabled.length}`, enabled.length);
  } else {
    // The local proxy calls its tools `<server>.<tool>`; a server connected without a proxy has no prefix.
    const names = availableTools.filter(t => !META_TOOLS.has(t.name)).map(t => t.name.match(/^([^.]+)\./)?.[1] ?? '');
    const count = new Set(names).size;
    servers = plural(`${count}`, count);
  }

  const isConnected = status === 'connected';
  const isConnecting = !isConnected && (isReconnecting || status === 'connecting' || status === 'reconnecting');
  const dot = isConnected ? 'connected' : isConnecting ? 'reconnecting' : 'error';
  const detail = isConnected ? servers : isConnecting ? 'connecting…' : 'not connected';

  return (
    <span
      className={`ase-mcp-status${muted ? ' ase-mcp-status--muted' : ''}`}
      title={isConnected ? 'Connected' : (!isConnecting && error) || undefined}>
      <span className={`ase-status-dot ase-status-dot--${dot}`} />
      {isRelay ? 'Relay' : 'Local'} · {detail}
    </span>
  );
};
