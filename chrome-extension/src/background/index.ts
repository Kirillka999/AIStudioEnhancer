import 'webextension-polyfill';
import {
  runWithBackwardsCompatibility,
  forceReconnectToMcpServer,
  disconnectFromMcpServer,
  checkMcpServerConnection,
  onMcpConnectionStatusChange,
  callToolWithBackwardsCompatibility,
  getPrimitivesWithBackwardsCompatibility,
  normalizeToolsFromPrimitives as normalizeTools,
  type TransportType,
} from '../mcpclient/index';
import { initDevDebugBridge } from './dev-debug-bridge';
import { RelayClient, normalizeRelayConfig } from './mcp-relay';
import type { McpMode, RelayConfig, ServerConfig } from '../../../pages/content/src/types/stores';

// Import message types for type safety
import type {
  BaseMessage,
  RequestMessage,
  ResponseMessage,
  McpMessageType,
  CallToolRequest,
  GetConnectionStatusRequest,
  GetToolsRequest,
  ForceReconnectRequest,
  GetServerConfigRequest,
  UpdateServerConfigRequest,
  HeartbeatRequest,
  ConnectionStatusChangedBroadcast,
  ToolUpdateBroadcast,
  ServerConfigUpdatedBroadcast,
  HeartbeatResponseBroadcast
} from '../../../pages/content/src/types/messages';
import { createLogger } from '@extension/shared/lib/logger';

// Default MCP server URLs

const logger = createLogger('BACKGROUND');

const DEFAULT_SSE_URL = 'http://localhost:3006/sse';
const DEFAULT_WEBSOCKET_URL = 'ws://localhost:3006/message';
const DEFAULT_STREAMABLE_HTTP_URL = 'http://localhost:3006';

// Connection type management
type ConnectionType = TransportType;
const DEFAULT_CONNECTION_TYPE: ConnectionType = 'sse';

function defaultUrlFor(type: ConnectionType): string {
  if (type === 'websocket') return DEFAULT_WEBSOCKET_URL;
  if (type === 'streamable-http') return DEFAULT_STREAMABLE_HTTP_URL;
  return DEFAULT_SSE_URL;
}

// Background script state management with connection type support
let serverUrl: string = DEFAULT_SSE_URL;
let connectionType: ConnectionType = DEFAULT_CONNECTION_TYPE;
let mcpMode: McpMode = 'local';
let relayConfig: RelayConfig = normalizeRelayConfig(null);
const relayClient = new RelayClient(() => applyStatus(false));
let isConnected: boolean = false;
let connectionCount: number = 0;

/**
 * Initialize server URL from Chrome storage
 * Replaces mcpInterface initialization functionality
 */
async function initializeServerConfig(): Promise<void> {
  try {
    const result = await chrome.storage.local.get<{
      mcpServerUrl?: string;
      mcpConnectionType?: ConnectionType;
      mcpMode?: McpMode;
      mcpRelay?: unknown;
    }>(['mcpServerUrl', 'mcpConnectionType', 'mcpMode', 'mcpRelay']);

    mcpMode = result.mcpMode === 'relay' ? 'relay' : 'local';
    relayConfig = normalizeRelayConfig(result.mcpRelay);
    relayClient.setConfig(relayConfig);

    // Load connection type first to determine default URL
    connectionType = (result.mcpConnectionType as ConnectionType) || DEFAULT_CONNECTION_TYPE;
    serverUrl = result.mcpServerUrl || defaultUrlFor(connectionType);
    
    logger.debug('[Background] Server config loaded from storage:', {
      url: serverUrl,
      type: connectionType
    });
  } catch (error) {
    logger.warn('[Background] Failed to load server config from storage, using defaults:', error);
    connectionType = DEFAULT_CONNECTION_TYPE;
    serverUrl = DEFAULT_SSE_URL;
  }
}

/** A message can wake the background up: nothing may use the server settings before they are read. */
const serverConfigLoaded = initializeServerConfig();

/**
 * Get the current server URL
 * Replaces mcpInterface.getServerUrl()
 */
function getServerUrl(): string {
  return serverUrl;
}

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
  }
  if (update.relay) relayConfig = normalizeRelayConfig(update.relay);

  const localChanged = serverUrl !== before.uri || connectionType !== before.connectionType;
  const relayChanged = JSON.stringify(relayConfig) !== JSON.stringify(before.relay);
  if (relayChanged) relayClient.setConfig(relayConfig);
  configRevision++;
  await chrome.storage.local.set({
    mcpMode,
    mcpRelay: relayConfig,
    ...(update.uri !== undefined && { mcpServerUrl: serverUrl, mcpConnectionType: connectionType }),
  });
  return mcpMode !== before.mode || (mcpMode === 'relay' ? relayChanged : localChanged || update.uri !== undefined);
}

// --- The source in use: the local server or the MCP relay ---

async function connectSource(force: boolean): Promise<void> {
  if (mcpMode === 'relay') {
    await disconnectFromMcpServer();
    await relayClient.connect();
  } else {
    await (force ? forceReconnectToMcpServer : runWithBackwardsCompatibility)(getServerUrl(), connectionType);
  }
}

const isSourceHealthy = (): Promise<boolean> =>
  mcpMode === 'relay' ? relayClient.isHealthy() : checkMcpServerConnection();

async function getSourceTools(forceRefresh: boolean): Promise<any[]> {
  if (mcpMode === 'relay') return (await relayClient.getTools(forceRefresh)).tools;
  return normalizeTools(await getPrimitivesWithBackwardsCompatibility(getServerUrl(), forceRefresh, connectionType));
}

const getRelayErrors = (): Record<string, string> => (mcpMode === 'relay' ? relayClient.errors : {});

/**
 * Get connection status
 * Replaces mcpInterface.getConnectionStatus()
 */
function getConnectionStatus(): boolean {
  return isConnected;
}

/**
 * Update connection status
 * Replaces mcpInterface.updateConnectionStatus()
 */
function updateConnectionStatus(status: boolean): void {
  isConnected = status;
  logger.debug('[Background] Connection status updated to:', status);
}

/**
 * Get connection count
 * Replaces mcpInterface.getConnectionCount()
 */
function getConnectionCount(): number {
  return connectionCount;
}

/**
 * Increment connection count
 */
function incrementConnectionCount(): void {
  connectionCount++;
}

/**
 * Decrement connection count
 */
function decrementConnectionCount(): void {
  connectionCount = Math.max(0, connectionCount - 1);
}

/**
 * Initialize the extension
 * 
 * This function is called once when the extension starts and handles:
 * - Server URL loading from storage
 * - Initial connection status check and broadcast
 * - Asynchronous server connection attempt if needed
 * - Initial tools fetching and broadcast if connected
 * 
 * The initialization is designed to be non-blocking and resilient to failures.
 */
async function initializeExtension() {
  logger.debug('Extension initializing...');

  // Initialize server configuration from storage
  await serverConfigLoaded;

  logger.debug('Extension initialized successfully');

  if (!isConnecting()) void connectToServer();
}

/** The connect sequence in progress (including the pauses between its attempts), or null. */
let currentRun: symbol | null = null;
const MAX_CONNECTION_ATTEMPTS = 3;

const isConnecting = (): boolean => currentRun !== null;

let lastPublishAt = 0;

/** Fetch the tools of the current source and send them to all pages. */
async function publishTools(): Promise<void> {
  const revision = configRevision;
  try {
    const tools = await getSourceTools(true);
    if (revision !== configRevision) return; // the settings were changed meanwhile
    lastPublishAt = Date.now();
    broadcastToolsUpdateToContentScripts(tools);
  } catch (error) {
    logger.warn('[Background] Error broadcasting tools:', error);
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
  if (force) updateConnectionStatus(false);

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      logger.debug(`Connecting to MCP (${mcpMode}, attempt ${attempt}/${maxAttempts})`);

      let ok = false;
      try {
        await connectSource(force);
        ok = true;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        logger.warn(`MCP server connection failed: ${lastError}`);
        // Connecting may have worked and only listing the tools failed.
        ok = mcpMode === 'local' && (await checkMcpServerConnection());
      }
      if (superseded()) {
        // This attempt may have been for the local server, which is not wanted any more.
        if (mcpMode === 'relay') void disconnectFromMcpServer();
        return { isConnected: getConnectionStatus(), error: 'Replaced by a newer connection request' };
      }

      updateConnectionStatus(ok);
      broadcastConnectionStatusToContentScripts(ok, !ok && force ? lastError : undefined);
      if (ok) {
        await publishTools();
        return { isConnected: true };
      }

      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 5000 * attempt));
        if (superseded()) return { isConnected: getConnectionStatus(), error: lastError };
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
  if (ok === getConnectionStatus()) return;
  logger.debug(`Connection status changed: ${!ok} -> ${ok}`);
  updateConnectionStatus(ok);
  broadcastConnectionStatusToContentScripts(ok);
  if (!ok && !isConnecting()) void connectToServer();
}

// The client reports drops it noticed itself (WebSocket close, failed call): show them now, not at the next check.
// Connects and deliberate disconnects are handled by their callers, so only drops are acted on.
onMcpConnectionStatusChange(event => {
  if (!event.dropped || mcpMode !== 'local') return;
  logger.debug('[Background] Connection dropped:', event.detail);
  applyStatus(false);
});

// One health check at a time; everyone asking while it runs shares it.
let lastHealthCheckAt = 0;
let healthCheckInFlight: Promise<boolean> | null = null;
function checkHealth(): Promise<boolean> {
  const mode = mcpMode;
  healthCheckInFlight ??= isSourceHealthy()
    .then(ok => {
      if (mode !== mcpMode) return getConnectionStatus(); // about the source used before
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
 * if the last real check is old, run one now (bounded, so heartbeats stay inside their 5s timeout).
 */
const STATUS_MAX_AGE = 10000;
const STATUS_WAIT = 4000;
async function getFreshConnectionStatus(): Promise<boolean> {
  if (isConnecting() || Date.now() - lastHealthCheckAt < STATUS_MAX_AGE) return getConnectionStatus();
  const wait = new Promise<boolean>(resolve => setTimeout(() => resolve(getConnectionStatus()), STATUS_WAIT));
  return Promise.race([checkHealth(), wait]);
}

// Set up a periodic connection check with enhanced recovery logic
const RELAY_RETRY_MS = 60000;
const PERIODIC_CHECK_INTERVAL = 15000; // real ping each time, so a stopped proxy shows within ~15s
setInterval(async () => {
  if (isConnecting()) return;

  // checkHealth applies a change (store, broadcast, start reconnect) itself.
  const wasConnected = getConnectionStatus();
  const isConnected = await checkHealth();

  if (isConnected && !wasConnected) {
    // Came back without connectToServer: also hand the pages the tools.
    await publishTools();
  } else if (isConnected && Object.keys(getRelayErrors()).length > 0 && Date.now() - lastPublishAt > RELAY_RETRY_MS) {
    // The relay works but some servers behind it did not: they may be back.
    await publishTools();
  } else if (wasConnected === isConnected) {
    // Keep content scripts in sync even when nothing changed.
    broadcastConnectionStatusToContentScripts(isConnected);
  }

  if (!isConnected && !isConnecting()) void connectToServer();
}, PERIODIC_CHECK_INTERVAL);

// Log active connections periodically
setInterval(() => {
  const connectionCount = getConnectionCount();
  if (connectionCount > 0) {
    logger.debug(`Active MCP content script connections: ${connectionCount}`);
  }
}, 60000);

// --- Error Handling ---
// Listen for unhandled errors in the service worker
// Note: This may not catch all async errors perfectly depending on how they propagate
// Telemetry gets a code only, never the message or stack.
self.addEventListener('unhandledrejection', event => {
  logger.error('Unhandled rejection in service worker:', event.reason);
});

self.addEventListener('error', event => {
  logger.error('Uncaught error in service worker:', event.error);
});

// --- Lifecycle Events ---

chrome.runtime.onStartup.addListener(() => {
  logger.debug('Browser startup detected.');
  // Re-check connection on startup
  initializeExtension().catch(err => logger.error('Error initializing on startup:', err));
});

// Firefox updates the extension by itself. Installing cuts off the pages that are open (a running tool loop would
// stop), so with an AI Studio tab open it waits: Firefox then installs the update at the next browser start.
chrome.runtime.onUpdateAvailable.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: '*://*.aistudio.google.com/*' });
  if (tabs.length === 0) chrome.runtime.reload();
});

// Start extension initialization
initializeExtension()
  .then(() => {
    logger.debug('Extension startup complete');
  })
  .catch(error => {
    logger.error('Error during extension initialization:', error);
    logger.debug('Extension will continue running with limited functionality');
  });

logger.debug('Background script loaded');
logger.debug("Edit 'chrome-extension/src/background/index.ts' and save to reload.");

if (import.meta.env.MODE === 'development') {
  initDevDebugBridge();
}

// --- Enhanced Message Handling ---

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Enhanced logging for debugging
  logger.debug('[Background] Received message:', {
    type: message.type || message.command,
    origin: message.origin || 'unknown',
    id: message.id,
    hasPayload: !!message.payload,
    from: sender.tab ? `tab-${sender.tab.id}` : 'extension'
  });

  /* ------------------------------------------------------------------ */
  /* MCP ContextBridge integration                                       */
  /* ------------------------------------------------------------------ */
  if (typeof message.type === 'string' && message.type.startsWith('mcp:')) {
    // Handle MCP messages asynchronously
    handleMcpMessage(message, sender, sendResponse);
    return true; // Keep channel open for async response
  }

  // Fallback – message not handled here
  logger.debug('[Background] Message not handled, ignoring:', message.type || message.command);
  return false;
});

/**
 * Enhanced MCP message handler with proper error handling, type safety, and response formatting
 * 
 * @param message - The message received from the content script
 * @param sender - Chrome runtime message sender information
 * @param sendResponse - Callback function to send response back to sender
 */
async function handleMcpMessage(
  message: RequestMessage, 
  sender: chrome.runtime.MessageSender, 
  sendResponse: (response: ResponseMessage) => void
) {
  const startTime = Date.now();
  const messageType = message.type as McpMessageType;
  
  try {
    await serverConfigLoaded;
    let result: any = null;
    const payload = message.payload || {};

    logger.debug(`Processing MCP message: ${messageType}`);

    switch (messageType) {
      case 'mcp:call-tool': {
        const { toolName, args, adapterName, timeoutMs } = payload as CallToolRequest & {
          adapterName?: string;
          timeoutMs?: number;
        };
        if (!toolName) {
          throw new Error('Tool name is required');
        }

        logger.debug(`Calling tool: ${toolName} from adapter: ${adapterName || 'unknown'}`);
        const callTimeoutMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : undefined;
        result =
          mcpMode === 'relay'
            ? await relayClient.callTool(toolName, args || {}, callTimeoutMs)
            : await callToolWithBackwardsCompatibility(getServerUrl(), toolName, args || {}, adapterName, connectionType, {
                timeoutMs: callTimeoutMs,
              });
        logger.debug(`Tool call completed: ${toolName}`);
        break;
      }

      case 'mcp:get-connection-status': {
        logger.debug('[Background] Getting current connection status');
        
        // Double-check the connection status to ensure accuracy
        const actualStatus = await getFreshConnectionStatus(); // applies and broadcasts a change itself
        
        result = { 
          status: actualStatus ? 'connected' : 'disconnected',
          isConnected: actualStatus,
          timestamp: Date.now()
        };
        break;
      }

      case 'mcp:get-tools': {
        const { forceRefresh = false } = payload as GetToolsRequest;
        logger.debug(`Getting tools (forceRefresh: ${forceRefresh})`);

        let mcpTools: any[] = [];
        try {
          mcpTools = await getSourceTools(forceRefresh);
          logger.debug(`Returning ${mcpTools.length} tools to content script`);
          // A refresh can change which servers fail; the reply has the tools only.
          if (forceRefresh && mcpMode === 'relay') broadcastToolsUpdateToContentScripts(mcpTools);
        } catch (error) {
          logger.error('[Background] Error getting tools:', error);
          mcpTools = [];
        }

        result = mcpTools;
        break;
      }

      case 'mcp:force-reconnect': {
        logger.debug('[Background] Force reconnect requested via context bridge');
        
        broadcastConnectionStatusToContentScripts(false, 'Reconnecting...');

        const timeout = new Promise<{ isConnected: boolean; error: string }>(resolve =>
          setTimeout(() => resolve({ isConnected: false, error: 'Reconnection timeout after 20 seconds' }), 20000),
        );
        // After the timeout the attempt keeps running and broadcasts its own outcome.
        const outcome = await Promise.race([connectToServer({ force: true }), timeout]);
        result = outcome.error ? outcome : { ...outcome, message: 'Reconnection completed' };
        break;
      }

      case 'mcp:get-server-config': {
        result = { ...currentServerConfig(), relayErrors: getRelayErrors() };
        break;
      }

      case 'mcp:update-server-config': {
        const { config } = payload as { config?: Partial<ServerConfig> };
        if (!config || (config.uri !== undefined && typeof config.uri !== 'string')) {
          throw new Error('Invalid server config');
        }
        const mustReconnect = await updateServerConfig(config);
        broadcastConfigUpdateToContentScripts(currentServerConfig());

        // Reconnect without blocking the response; connectToServer broadcasts the outcome.
        if (mustReconnect) {
          const revision = configRevision;
          void connectToServer({ force: true }).then(outcome => {
            // Do not leave the pages with the tools of the previous source.
            if (!outcome.isConnected && revision === configRevision) broadcastToolsUpdateToContentScripts([]);
          });
        }

        result = { success: true };
        break;
      }

      case 'mcp:heartbeat': {
        // Handle heartbeat from content script
        const { timestamp } = payload;
        const isConnected = await getFreshConnectionStatus();
        
        result = {
          timestamp: Date.now(),
          isConnected,
          receivedTimestamp: timestamp
        };

        // Also broadcast heartbeat response via context bridge
        if (message.id) {
          // Send heartbeat response event to all tabs
          setTimeout(() => {
            chrome.tabs.query({}, (tabs) => {
              tabs.forEach(tab => {
                if (tab.id) {
                  chrome.tabs.sendMessage(tab.id, {
                    type: 'mcp:heartbeat-response',
                    payload: { timestamp: Date.now(), isConnected },
                    origin: 'background',
                    timestamp: Date.now()
                  }).catch(() => {
                    // Ignore errors for tabs that can't receive messages
                  });
                }
              });
            });
          }, 0);
        }
        break;
      }

      default:
        throw new Error(`Unhandled MCP message type: ${messageType}`);
    }

    // Calculate processing time
    const processingTime = Date.now() - startTime;
    logger.debug(`MCP message ${messageType} processed in ${processingTime}ms`);

    // Send successful response with proper structure
    sendResponse({ 
      type: `${messageType}:response`,
      payload: result,
      success: true,
      timestamp: Date.now(),
      processingTime,
      origin: 'background',
      id: message.id
    });
    
  } catch (error) {
    const processingTime = Date.now() - startTime;
    const errorMessage = error instanceof Error ? error.message : String(error);
    
    logger.error(`MCP message handling error (${processingTime}ms):`, error);
    
    // Send error response with proper structure
    sendResponse({ 
      type: `${messageType}:response`,
      error: errorMessage,
      success: false,
      timestamp: Date.now(),
      processingTime,
      origin: 'background',
      id: message.id
    });
  }
}

/**
 * Broadcast connection status to all content scripts via context bridge
 * 
 * @param isConnected - Whether the MCP server is connected
 * @param error - Optional error message if connection failed
 */
function broadcastConnectionStatusToContentScripts(isConnected: boolean, error?: string) {
  const status = error ? 'error' : (isConnected ? 'connected' : 'disconnected');
  
  logger.debug(`Broadcasting connection status: ${status} (connected: ${isConnected})`);
  
  const broadcastMessage: BaseMessage & { payload: ConnectionStatusChangedBroadcast } = {
    type: 'connection:status-changed',
    payload: {
      status: status as any, // Type assertion needed due to status calculation
      error: error || undefined,
      isConnected,
      timestamp: Date.now()
    },
    origin: 'background',
    timestamp: Date.now()
  };
  
  chrome.tabs.query({}, (tabs) => {
    tabs.forEach(tab => {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, broadcastMessage).catch(() => {
          // Ignore errors for tabs that can't receive messages
        });
      }
    });
  });
}

/**
 * Broadcast tools update to all content scripts via context bridge
 * 
 * @param tools - Array of available MCP tools
 */
async function broadcastToolsUpdateToContentScripts(mcpTools: any[]) {
  const tools = [...mcpTools];
  logger.debug(`Broadcasting tools update to content scripts: ${tools.length} tools`);

  const broadcastMessage: BaseMessage & { payload: ToolUpdateBroadcast } = {
    type: 'mcp:tool-update',
    payload: {
      tools,
      relayErrors: getRelayErrors()
    },
    origin: 'background',
    timestamp: Date.now()
  };

  chrome.tabs.query({}, (tabs) => {
    tabs.forEach(tab => {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, broadcastMessage).catch(() => {
          // Ignore errors for tabs that can't receive messages
        });
      }
    });
  });
}

/**
 * Broadcast server config update to all content scripts via context bridge
 * 
 * @param config - The updated server configuration
 */
function broadcastConfigUpdateToContentScripts(config: ServerConfig) {
  logger.debug(`Broadcasting config update to content scripts: ${config.mode}`);
  
  const broadcastMessage: BaseMessage & { payload: ServerConfigUpdatedBroadcast } = {
    type: 'mcp:server-config-updated',
    payload: {
      config
    },
    origin: 'background',
    timestamp: Date.now()
  };
  
  chrome.tabs.query({}, (tabs) => {
    tabs.forEach(tab => {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, broadcastMessage).catch(() => {
          // Ignore errors for tabs that can't receive messages
        });
      }
    });
  });
}

