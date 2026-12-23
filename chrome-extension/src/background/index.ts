import 'webextension-polyfill';
import { exampleThemeStorage } from '@extension/storage';
import {
  runWithBackwardsCompatibility,
  isMcpServerConnected,
  forceReconnectToMcpServer,
  checkMcpServerConnection,
  onMcpConnectionStatusChange,
  callToolWithBackwardsCompatibility,
  getPrimitivesWithBackwardsCompatibility,
  normalizeToolsFromPrimitives as normalizeTools,
  type TransportType,
} from '../mcpclient/index';
import { initDevDebugBridge } from './dev-debug-bridge';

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
let isConnected: boolean = false;
let connectionCount: number = 0;

/**
 * Initialize server URL from Chrome storage
 * Replaces mcpInterface initialization functionality
 */
async function initializeServerConfig(): Promise<void> {
  try {
    const result = await chrome.storage.local.get<{ mcpServerUrl?: string; mcpConnectionType?: ConnectionType }>(['mcpServerUrl', 'mcpConnectionType']);
    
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

/**
 * Get the current server URL
 * Replaces mcpInterface.getServerUrl()
 */
function getServerUrl(): string {
  return serverUrl;
}

/**
 * Update the server configuration
 * Replaces mcpInterface.updateServerUrl()
 */
function updateServerConfig(url: string, type?: ConnectionType): void {
  serverUrl = url;
  if (type) {
    connectionType = type;
  }
  logger.debug('[Background] Server config updated to:', { url, type: connectionType });
}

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
 * - Theme initialization
 * - Server URL loading from storage
 * - Initial connection status check and broadcast
 * - Asynchronous server connection attempt if needed
 * - Initial tools fetching and broadcast if connected
 * 
 * The initialization is designed to be non-blocking and resilient to failures.
 */
async function initializeExtension() {
  logger.debug('Extension initializing...');

  // Initialize theme
  try {
    const theme = await exampleThemeStorage.get();
    logger.debug('Theme initialized:', theme);
  } catch (error) {
    logger.warn('Error initializing theme, continuing with defaults:', error);
  }

  // Initialize server configuration from storage
  await initializeServerConfig();

  logger.debug('Extension initialized successfully');

  if (!isConnecting()) void connectToServer();
}

/** The connect sequence in progress (including the pauses between its attempts), or null. */
let currentRun: symbol | null = null;
const MAX_CONNECTION_ATTEMPTS = 3;

const isConnecting = (): boolean => currentRun !== null;

/** Fetch the tools of the current server and send them to all pages. */
async function publishTools(): Promise<void> {
  const uri = getServerUrl();
  try {
    const primitives = await getPrimitivesWithBackwardsCompatibility(uri, true, connectionType);
    if (uri !== getServerUrl()) return; // the server was changed meanwhile
    broadcastToolsUpdateToContentScripts(normalizeTools(primitives));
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
      const uri = getServerUrl();
      logger.debug(`Connecting to MCP server via ${connectionType} (attempt ${attempt}/${maxAttempts}): ${uri}`);

      let ok = false;
      try {
        await (force ? forceReconnectToMcpServer : runWithBackwardsCompatibility)(uri, connectionType);
        ok = true;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        logger.warn(`MCP server connection failed: ${lastError}`);
        // Connecting may have worked and only listing the tools failed.
        ok = await checkMcpServerConnection();
      }
      if (superseded()) return { isConnected: getConnectionStatus(), error: 'Replaced by a newer connection request' };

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
  if (!event.dropped) return;
  logger.debug('[Background] Connection dropped:', event.detail);
  applyStatus(false);
});

// One health check at a time; everyone asking while it runs shares it.
let lastHealthCheckAt = 0;
let healthCheckInFlight: Promise<boolean> | null = null;
function checkHealth(): Promise<boolean> {
  healthCheckInFlight ??= checkMcpServerConnection()
    .then(ok => {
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
const PERIODIC_CHECK_INTERVAL = 15000; // real ping each time, so a stopped proxy shows within ~15s
setInterval(async () => {
  if (isConnecting()) return;

  // checkHealth applies a change (store, broadcast, start reconnect) itself.
  const wasConnected = getConnectionStatus();
  const isConnected = await checkHealth();

  if (isConnected && !wasConnected) {
    // Came back without connectToServer: also hand the pages the tools.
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

chrome.runtime.onInstalled.addListener(async details => {
  logger.debug('Extension installed or updated:', details.reason);

  const currentVersion = chrome.runtime.getManifest().version;
  const installDate = new Date().toISOString();

  // Perform initial setup on first install
  if (details.reason === 'install') {
    logger.debug('Performing first-time installation setup.');

    await chrome.storage.local.set({ installDate, version: currentVersion });
  } else if (details.reason === 'update') {
    const previousVersion = details.previousVersion || 'unknown';
    logger.debug(`Extension updated from ${previousVersion} to ${currentVersion}`);

    // Store version information
    await chrome.storage.local.set({
      version: currentVersion,
      previousVersion: previousVersion,
      lastUpdateDate: new Date().toISOString()
    });

    // Broadcast version update to content scripts
    setTimeout(() => {
      chrome.tabs.query({}, (tabs) => {
        tabs.forEach(tab => {
          if (tab.id) {
            chrome.tabs.sendMessage(tab.id, {
              type: 'app:version-updated',
              data: {
                oldVersion: previousVersion,
                newVersion: currentVersion,
                timestamp: Date.now()
              }
            }).catch(() => {
              // Ignore errors for tabs that can't receive messages
            });
          }
        });
      });
    }, 1000); // Delay to ensure content scripts are ready
  }
});

chrome.runtime.onStartup.addListener(() => {
  logger.debug('Browser startup detected.');
  // Re-check connection on startup
  initializeExtension().catch(err => logger.error('Error initializing on startup:', err));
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
        result = await callToolWithBackwardsCompatibility(getServerUrl(), toolName, args || {}, adapterName, connectionType, {
          timeoutMs: typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : undefined,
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
          const primitives = await getPrimitivesWithBackwardsCompatibility(getServerUrl(), forceRefresh, connectionType);
          logger.debug(`Retrieved ${primitives.length} primitives from server`);

          // Use the helper function to normalize tools with proper schema handling
          mcpTools = normalizeTools(primitives);
          logger.debug(`Returning ${mcpTools.length} normalized tools to content script`);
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
        const stored = await chrome.storage.local.get<{ mcpServerUrl?: string; mcpConnectionType?: ConnectionType }>(['mcpServerUrl', 'mcpConnectionType']);
        result = { 
          uri: stored.mcpServerUrl || defaultUrlFor(connectionType),
          connectionType: stored.mcpConnectionType || connectionType
        };
        break;
      }

      case 'mcp:update-server-config': {
        const { config } = payload;
        if (!config || typeof config.uri !== 'string') {
          throw new Error('Invalid server config: uri is required');
        }

        // Auto-detect connection type from URI if not specified
        let newType = config.connectionType as ConnectionType;
        logger.debug(`Received connection type: ${config.connectionType}, parsed as: ${newType}`);
        if (!newType) {
          try {
            const url = new URL(config.uri);
            newType = (url.protocol === 'ws:' || url.protocol === 'wss:') ? 'websocket' : 'sse';
          } catch {
            newType = connectionType; // fallback to current type
          }
        }
        logger.debug(`Updating server config to: ${config.uri} (${newType})`);
        
        // Update storage and background script state
        await chrome.storage.local.set({ 
          mcpServerUrl: config.uri,
          mcpConnectionType: newType
        });
        updateServerConfig(config.uri, newType);
        
        // Broadcast config update immediately
        broadcastConfigUpdateToContentScripts({ uri: config.uri, connectionType: newType });
        
        // Reconnect without blocking the response; connectToServer broadcasts the outcome.
        void connectToServer({ force: true });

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
      tools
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
function broadcastConfigUpdateToContentScripts(config: { uri: string; connectionType?: string }) {
  logger.debug(`Broadcasting config update to content scripts: ${config.uri}`);
  
  const broadcastMessage: BaseMessage & { payload: ServerConfigUpdatedBroadcast } = {
    type: 'mcp:server-config-updated',
    payload: {
      config: config as any // Type assertion due to partial config structure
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

