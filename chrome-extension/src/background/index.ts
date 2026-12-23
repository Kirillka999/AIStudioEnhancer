import { createLogger } from '@extension/shared/lib/logger';
import { initDevDebugBridge } from './dev-debug-bridge';
import { LocalClient } from './mcp-local';
import { RelayClient, normalizeRelayConfig } from './mcp-relay';
import type { McpBroadcasts, McpRequests } from '../../../pages/content/src/types/messages';
import type { ConnectionType, McpMode, RelayConfig, ServerConfig, Tool } from '../../../pages/content/src/types/stores';

const logger = createLogger('BACKGROUND');

const DEFAULT_URLS: Record<ConnectionType, string> = {
  sse: 'http://localhost:3006/sse',
  websocket: 'ws://localhost:3006/message',
  'streamable-http': 'http://localhost:3006',
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Sends a message to all pages. */
function broadcast<K extends keyof McpBroadcasts>(type: K, payload: McpBroadcasts[K]): void {
  chrome.tabs.query({}, tabs => {
    for (const { id } of tabs) {
      // Fails for every tab without our content script.
      if (id) chrome.tabs.sendMessage(id, { type, payload }).catch(() => {});
    }
  });
}

// --- Server settings ---

let serverUrl = DEFAULT_URLS.sse;
let connectionType: ConnectionType = 'sse';
let mcpMode: McpMode = 'local';
let relayConfig: RelayConfig = normalizeRelayConfig(null);

// The clients report a connection they lost at once, without waiting for the next check.
const localClient = new LocalClient(() => {
  if (mcpMode === 'local') applyStatus(false);
});
const relayClient = new RelayClient(() => applyStatus(false));

async function loadServerConfig(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get<{
      mcpServerUrl?: string;
      mcpConnectionType?: ConnectionType;
      mcpMode?: McpMode;
      mcpRelay?: unknown;
    }>(['mcpServerUrl', 'mcpConnectionType', 'mcpMode', 'mcpRelay']);
    mcpMode = stored.mcpMode === 'relay' ? 'relay' : 'local';
    relayConfig = normalizeRelayConfig(stored.mcpRelay);
    connectionType = stored.mcpConnectionType || 'sse';
    serverUrl = stored.mcpServerUrl || DEFAULT_URLS[connectionType];
  } catch (error) {
    logger.error('Could not read the server settings, using the defaults:', error);
  }
  relayClient.setConfig(relayConfig);
  localClient.setConfig(serverUrl, connectionType);
}

/** A message can wake the background up: nothing may use the server settings before they are read. */
const serverConfigLoaded = loadServerConfig();

const currentServerConfig = (): ServerConfig => ({ mode: mcpMode, uri: serverUrl, connectionType, relay: relayConfig });

/** Bumped by every settings change, so that work started for the old settings can tell. */
let configRevision = 0;

/** Stores the given settings and applies them. Returns whether to reconnect (saving the local server always does). */
async function updateServerConfig(update: Partial<ServerConfig>): Promise<boolean> {
  const before = currentServerConfig();
  if (update.mode === 'local' || update.mode === 'relay') mcpMode = update.mode;
  if (update.uri !== undefined) {
    serverUrl = update.uri;
    connectionType = update.connectionType || (/^wss?:/i.test(update.uri) ? 'websocket' : 'sse');
    localClient.setConfig(serverUrl, connectionType);
  }
  if (update.relay) relayConfig = normalizeRelayConfig(update.relay);

  const relayChanged = JSON.stringify(relayConfig) !== JSON.stringify(before.relay);
  if (relayChanged) relayClient.setConfig(relayConfig);
  configRevision++;
  await chrome.storage.local.set({
    mcpMode,
    mcpRelay: relayConfig,
    ...(update.uri !== undefined && { mcpServerUrl: serverUrl, mcpConnectionType: connectionType }),
  });
  return mcpMode !== before.mode || (mcpMode === 'relay' ? relayChanged : update.uri !== undefined);
}

// --- The source in use: the local server or the MCP relay ---

async function connectSource(force: boolean): Promise<void> {
  if (force || mcpMode === 'relay') await localClient.disconnect();
  await (mcpMode === 'relay' ? relayClient : localClient).connect();
}

const isSourceHealthy = (): Promise<boolean> => (mcpMode === 'relay' ? relayClient : localClient).isHealthy();

const getSourceTools = async (forceRefresh: boolean): Promise<Tool[]> =>
  mcpMode === 'relay' ? (await relayClient.getTools(forceRefresh)).tools : localClient.getTools();

const getRelayErrors = (): Record<string, string> => (mcpMode === 'relay' ? relayClient.errors : {});

const broadcastTools = (tools: Tool[]): void => broadcast('mcp:tool-update', { tools, relayErrors: getRelayErrors() });

// --- Connection ---

let isConnected = false;

/** The connect sequence in progress (including the pauses between its attempts), or null. */
let currentRun: symbol | null = null;
const MAX_CONNECTION_ATTEMPTS = 3;

const isConnecting = (): boolean => currentRun !== null;

const broadcastStatus = (error?: string): void =>
  broadcast('connection:status-changed', {
    status: error ? 'error' : isConnected ? 'connected' : 'disconnected',
    error,
  });

let lastPublishAt = 0;

/** Fetch the tools of the current source and send them to all pages. */
async function publishTools(): Promise<void> {
  const revision = configRevision;
  try {
    const tools = await getSourceTools(true);
    if (revision !== configRevision) return; // the settings were changed meanwhile
    lastPublishAt = Date.now();
    broadcastTools(tools);
  } catch (error) {
    logger.warn('Could not list the tools:', error);
  }
}

/**
 * Connect to the configured server and publish the status and tools. This is the only place that connects.
 *
 * The address is read again for every attempt, and a newer call takes over from an older one, so a retry can
 * never bring back a server the user has switched away from.
 *
 * @param force - drop the current connection first, try once, and show a failure as an error (user actions)
 */
async function connectToServer({ force = false } = {}): Promise<{ isConnected: boolean; error?: string }> {
  const run = Symbol('connect');
  currentRun = run;
  const superseded = () => currentRun !== run;
  const maxAttempts = force ? 1 : MAX_CONNECTION_ATTEMPTS;
  let lastError: string | undefined;
  if (force) isConnected = false;

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let ok = false;
      try {
        await connectSource(force);
        ok = true;
      } catch (error) {
        lastError = errorText(error);
        logger.warn(`Connection failed (${mcpMode}, attempt ${attempt}/${maxAttempts}): ${lastError}`);
      }
      if (superseded()) {
        // This attempt may have been for the local server, which is not wanted any more.
        if (mcpMode === 'relay') void localClient.disconnect();
        return { isConnected, error: 'Replaced by a newer connection request' };
      }

      isConnected = ok;
      broadcastStatus(!ok && force ? lastError : undefined);
      if (ok) {
        await publishTools();
        return { isConnected: true };
      }

      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 5000 * attempt));
        if (superseded()) return { isConnected, error: lastError };
      }
    }
    // The periodic check keeps trying.
    return { isConnected: false, error: lastError };
  } finally {
    if (!superseded()) currentRun = null;
  }
}

/** Applies a health result: on a change, store it, tell the pages, and on a drop start reconnecting. */
function applyStatus(ok: boolean): void {
  if (ok === isConnected) return;
  isConnected = ok;
  broadcastStatus();
  if (!ok && !isConnecting()) void connectToServer();
}

// One health check at a time; everyone asking while it runs shares it.
let lastHealthCheckAt = 0;
let healthCheckInFlight: Promise<boolean> | null = null;
function checkHealth(): Promise<boolean> {
  const mode = mcpMode;
  healthCheckInFlight ??= isSourceHealthy()
    .then(ok => {
      if (mode !== mcpMode) return isConnected; // about the source used before
      lastHealthCheckAt = Date.now();
      // Also covers a check that finishes after the caller stopped waiting. A connect in progress sets the status itself.
      if (!isConnecting()) applyStatus(ok);
      return ok;
    })
    .finally(() => {
      healthCheckInFlight = null;
    });
  return healthCheckInFlight;
}

/**
 * Status for content scripts. Timers do not run while the worker is asleep, so the cached flag can lag:
 * if the last real check is old, run one now (bounded, so that the answer stays inside the page's 5s timeout).
 */
const STATUS_MAX_AGE = 10000;
const STATUS_WAIT = 4000;
async function getFreshConnectionStatus(): Promise<boolean> {
  if (isConnecting() || Date.now() - lastHealthCheckAt < STATUS_MAX_AGE) return isConnected;
  const wait = new Promise<boolean>(resolve => setTimeout(() => resolve(isConnected), STATUS_WAIT));
  return Promise.race([checkHealth(), wait]);
}

const RELAY_RETRY_MS = 60000;
const PERIODIC_CHECK_INTERVAL = 15000; // real ping each time, so a stopped proxy shows within ~15s
setInterval(async () => {
  if (isConnecting()) return;

  // checkHealth applies a change (store, broadcast, start reconnect) itself.
  const wasConnected = isConnected;
  const ok = await checkHealth();

  if (ok && !wasConnected) {
    // Came back without connectToServer: also hand the pages the tools.
    await publishTools();
  } else if (ok && Object.keys(getRelayErrors()).length > 0 && Date.now() - lastPublishAt > RELAY_RETRY_MS) {
    // The relay works but some servers behind it did not: they may be back.
    await publishTools();
  } else if (wasConnected === ok) {
    // Pages list the tools again on every "connected": this is how they notice a server that the proxy started late.
    broadcastStatus();
  }

  if (!ok && !isConnecting()) void connectToServer();
}, PERIODIC_CHECK_INTERVAL);

// Firefox updates the extension by itself. Installing cuts off the pages that are open (a running tool loop would
// stop), so with an AI Studio tab open it waits: Firefox then installs the update at the next browser start.
chrome.runtime.onUpdateAvailable.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: '*://*.aistudio.google.com/*' });
  if (tabs.length === 0) chrome.runtime.reload();
});

// --- Requests from the pages ---

const RECONNECT_TIMEOUT_MS = 20_000;

const handlers: { [K in keyof McpRequests]: (r: McpRequests[K]['request']) => Promise<McpRequests[K]['response']> } = {
  'mcp:call-tool': ({ toolName, args, timeoutMs }) =>
    (mcpMode === 'relay' ? relayClient : localClient).callTool(toolName, args, timeoutMs),

  'mcp:get-connection-status': async () => ({
    status: (await getFreshConnectionStatus()) ? 'connected' : 'disconnected',
  }),

  // A failure has to reach the page as one: an empty list would erase the tools from System Instructions.
  'mcp:get-tools': async ({ forceRefresh }) => {
    const tools = await getSourceTools(forceRefresh);
    // A refresh can change which servers fail; the reply has the tools only.
    if (forceRefresh && mcpMode === 'relay') broadcastTools(tools);
    return tools;
  },

  'mcp:force-reconnect': () => {
    broadcast('connection:status-changed', { status: 'error', error: 'Reconnecting...' });
    const timeout = new Promise<{ isConnected: boolean; error: string }>(resolve =>
      setTimeout(
        () => resolve({ isConnected: false, error: 'Reconnection timeout after 20 seconds' }),
        RECONNECT_TIMEOUT_MS,
      ),
    );
    // After the timeout the attempt keeps running and broadcasts its own outcome.
    return Promise.race([connectToServer({ force: true }), timeout]);
  },

  'mcp:get-server-config': async () => ({ ...currentServerConfig(), relayErrors: getRelayErrors() }),

  'mcp:update-server-config': async ({ config }) => {
    const mustReconnect = await updateServerConfig(config);
    broadcast('mcp:server-config-updated', { config: currentServerConfig() });

    // Reconnect without blocking the response; connectToServer broadcasts the outcome.
    if (mustReconnect) {
      const revision = configRevision;
      void connectToServer({ force: true }).then(outcome => {
        // Do not leave the pages with the tools of the previous source.
        if (!outcome.isConnected && revision === configRevision) broadcastTools([]);
      });
    }
    return currentServerConfig();
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = handlers[message?.type as keyof McpRequests] as ((request: any) => Promise<unknown>) | undefined;
  if (!handler) return false;
  serverConfigLoaded
    .then(() => handler(message.payload))
    .then(
      payload => sendResponse({ payload }),
      error => {
        logger.warn(`${message.type} failed:`, error);
        sendResponse({ error: errorText(error) });
      },
    );
  return true; // the answer comes later
});

void serverConfigLoaded.then(() => {
  if (!isConnecting()) void connectToServer();
});

if (import.meta.env.MODE === 'development') {
  initDevDebugBridge();
}
