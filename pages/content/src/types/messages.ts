/** Messages between the page and the background script. A request is answered with `{ payload }` or `{ error }`. */
import type { ConnectionStatus, ServerConfig, Tool } from './stores';

export interface McpRequests {
  'mcp:call-tool': {
    request: { toolName: string; args: Record<string, unknown>; timeoutMs?: number };
    response: any;
  };
  'mcp:get-connection-status': { request: object; response: { status: ConnectionStatus } };
  'mcp:get-tools': { request: { forceRefresh: boolean }; response: Tool[] };
  'mcp:force-reconnect': { request: object; response: { isConnected: boolean; error?: string } };
  'mcp:get-server-config': { request: object; response: ServerConfig & { relayErrors: Record<string, string> } };
  /** Answers with the settings as they were saved. */
  'mcp:update-server-config': { request: { config: Partial<ServerConfig> }; response: ServerConfig };
}

/** Sent by the background script to all pages. */
export interface McpBroadcasts {
  'connection:status-changed': { status: ConnectionStatus; error?: string };
  /** `relayErrors` (MCP relay only): server name -> why it has no tools. */
  'mcp:tool-update': { tools: Tool[]; relayErrors: Record<string, string> };
  'mcp:server-config-updated': { config: ServerConfig };
}
