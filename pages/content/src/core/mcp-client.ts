/**
 * The page's side of MCP: asks the background script (which owns the connection) and keeps the connection and
 * tool stores up to date with what it reports.
 */
import { createLogger } from '@extension/shared/lib/logger';
import { useConnectionStore } from '../stores/connection.store';
import { useToolStore } from '../stores/tool.store';
import { useUIStore } from '../stores/ui.store';
import type { McpBroadcasts, McpRequests } from '../types/messages';
import type { ConnectionStatus, ServerConfig, Tool } from '../types/stores';
import { META_TOOLS, runMetaTool } from './metaTools';

const logger = createLogger('McpClient');

const HEARTBEAT_INTERVAL_MS = 30_000;

// --- Messages ---

function sendOnce(type: string, payload: unknown, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Message timeout after ${timeoutMs}ms for ${type}`)), timeoutMs);
    chrome.runtime.sendMessage({ type, payload }, response => {
      clearTimeout(timer);
      const error = chrome.runtime.lastError?.message ?? response?.error;
      if (error) reject(new Error(error));
      else resolve(response?.payload);
    });
  });
}

async function send<K extends keyof McpRequests>(
  type: K,
  payload: McpRequests[K]['request'],
  { timeoutMs = 5000, retries = 3 } = {},
): Promise<McpRequests[K]['response']> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sendOnce(type, payload, timeoutMs);
    } catch (error) {
      // Without an id the extension was updated or removed: this page has no background script any more.
      if (attempt >= retries || !chrome.runtime?.id) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}

const listeners: { [K in keyof McpBroadcasts]: (payload: McpBroadcasts[K]) => void } = {
  'connection:status-changed': ({ status, error }) => applyStatus(status, error),
  'mcp:tool-update': ({ tools, relayErrors }) => {
    useToolStore.getState().setAvailableTools(tools);
    useConnectionStore.getState().setRelayErrors(relayErrors);
  },
  'mcp:server-config-updated': ({ config }) => useConnectionStore.getState().setServerConfig(config),
};

// --- State ---

function applyStatus(status: ConnectionStatus, error?: string): void {
  const store = useConnectionStore.getState();
  if (status !== 'connected') {
    store.setDisconnected(error);
    return;
  }
  store.setConnected();
  // Every "connected" lists the tools again, which is how servers that the local proxy starts late get noticed.
  // The relay would ask every remote server each time, so there the background's list is used; it sends every
  // change by itself.
  getAvailableTools(store.serverConfig.mode === 'local').catch(err => logger.warn('Could not list the tools:', err));
}

async function checkStatus({ onlyChanges = false } = {}): Promise<void> {
  try {
    const { status } = await send('mcp:get-connection-status', {}, { retries: onlyChanges ? 0 : 3 });
    if (!onlyChanges || status !== useConnectionStore.getState().status) applyStatus(status);
  } catch (error) {
    logger.debug('Could not get the connection status:', error);
  }
}

async function getAvailableTools(forceRefresh: boolean): Promise<void> {
  // The relay may wait up to 15s for a slow server.
  const tools: Tool[] = await send('mcp:get-tools', { forceRefresh }, { timeoutMs: 20_000 });
  useToolStore.getState().setAvailableTools(tools);
}

async function updateServerConfig(config: Partial<ServerConfig>): Promise<void> {
  const saved = await send('mcp:update-server-config', { config }, { timeoutMs: 15_000 });
  useConnectionStore.getState().setServerConfig(saved);
}

async function forceReconnect(): Promise<boolean> {
  const store = useConnectionStore.getState();
  store.startReconnecting();
  try {
    const { isConnected, error } = await send('mcp:force-reconnect', {}, { timeoutMs: 25_000 });
    if (isConnected) applyStatus('connected');
    else store.setDisconnected(error || 'Reconnect attempt failed');
    return isConnected;
  } catch (error) {
    store.setDisconnected(`Reconnect failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

// --- Tool calls ---

/** Wording of an error about the arguments, which Gemini can correct if it sees the schema. */
const SCHEMA_HINT_TRIGGER = /invalid|requir|schema|argument|parameter|missing|must be|expected/i;

/** The error text, with the tool's schema added if the arguments seem to be the problem. */
function withSchemaHint(toolName: string, text: string): string {
  if (!SCHEMA_HINT_TRIGGER.test(text) || text.includes('Expected input_schema')) return text;
  const tool = useToolStore.getState().availableTools.find(t => t.name === toolName);
  if (!tool) return text;
  return `${text}\n\nExpected input_schema for ${toolName}:\n${JSON.stringify(tool.input_schema, null, 2)}`;
}

async function callTool(toolName: string, args: Record<string, unknown>): Promise<any> {
  // These need no server, so they work without a connection too.
  if (META_TOOLS.has(toolName)) return runMetaTool(toolName, args);

  const { status } = useConnectionStore.getState();
  if (status !== 'connected') {
    throw new Error(`Not connected to MCP server. Current status: ${status}. Please check your connection.`);
  }

  // The background applies the user's timeout to the MCP request; wait a little longer for its answer.
  const timeoutMs = useUIStore.getState().toolCallTimeoutSec * 1000;
  let result: any;
  try {
    // Never repeat a tool call here: a failed one may still have run on the server. The orchestrator decides.
    result = await send('mcp:call-tool', { toolName, args, timeoutMs }, { timeoutMs: timeoutMs + 5_000, retries: 0 });
  } catch (error) {
    throw new Error(withSchemaHint(toolName, error instanceof Error ? error.message : String(error)));
  }

  // Most tool errors are ordinary results, and some servers do not even mark them with `isError`.
  const item = Array.isArray(result?.content)
    ? result.content.find((c: any) => c?.type === 'text' && typeof c.text === 'string')
    : undefined;
  if (item && item.text.length <= 600) {
    const { text } = item;
    if (result.isError === true || text.startsWith('Error') || text.startsWith(`${toolName} `)) {
      item.text = withSchemaHint(toolName, text);
    }
  }
  return result;
}

// --- Start ---

async function start(): Promise<void> {
  chrome.runtime.onMessage.addListener(message => {
    listeners[message?.type as keyof McpBroadcasts]?.(message.payload);
  });
  // Also wakes the background script up if the browser stopped it.
  setInterval(() => void checkStatus({ onlyChanges: true }), HEARTBEAT_INTERVAL_MS);

  // The settings come first: listing the tools depends on the mode.
  try {
    const { relayErrors, ...config } = await send('mcp:get-server-config', {});
    useConnectionStore.getState().setServerConfig(config);
    useConnectionStore.getState().setRelayErrors(relayErrors);
  } catch (error) {
    logger.error('Could not get the server settings:', error);
  }
  await checkStatus();
}

void start();

export const mcpClient = { callTool, checkStatus, forceReconnect, getAvailableTools, updateServerConfig };
