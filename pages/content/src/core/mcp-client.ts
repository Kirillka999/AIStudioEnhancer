import { contextBridge } from './context-bridge';
import { useConnectionStore } from '../stores/connection.store';
import { useToolStore } from '../stores/tool.store';
import { useUIStore } from '../stores/ui.store';
import type { ServerConfig, ConnectionStatus } from '../types/stores';
import type { GetServerConfigResponse } from '../types/messages';
import { createLogger } from '@extension/shared/lib/logger';
import { META_TOOLS, runMetaTool } from './metaTools';

const logger = createLogger('McpClient');
const logMessage = (message: string): void => logger.debug(message);

// Wording that marks a tool error as an argument/validation failure worth
// answering with the expected schema (proxy/Zod errors).
const SCHEMA_HINT_TRIGGER = /invalid|requir|schema|argument|parameter|missing|must be|expected/i;

/**
 * McpClient – Enhanced wrapper around ContextBridge for communicating with the
 * background script and managing MCP (Model Context Protocol) connections.
 *
 * This class provides:
 * - Type-safe communication with the background script
 * - Automatic state synchronization with Zustand stores
 * - Connection heartbeat and health monitoring
 * - Tool execution and management
 * - Server configuration handling
 * - Comprehensive error handling and recovery
 *
 * The client follows a singleton pattern to ensure consistent state management
 * across the entire content script lifecycle.
 */
class McpClient {
  private static instance: McpClient | null = null;
  private isInitialized = false;
  private heartbeatInterval: number | null = null;
  private readonly HEARTBEAT_INTERVAL = 30000; // 30 seconds

  private constructor() {
    this.initialize();
  }

  /**
   * Initialize the MCP client and set up message listeners with enhanced error handling
   */
  private initialize(): void {
    if (this.isInitialized) {
      logMessage('Already initialized');
      return;
    }

    try {
      logMessage('Starting initialization...');

      // Initialize context bridge first
      contextBridge.initialize();
      logMessage('Context bridge initialized');

      // Set up message listeners for background script communication
      this.setupMessageListeners();
      logMessage('Message listeners setup complete');

      // Start heartbeat to maintain connection awareness
      this.startHeartbeat();
      logMessage('Heartbeat started');

      // Mark as initialized before requesting initial state to prevent race conditions
      this.isInitialized = true;

      // Request initial connection status and server config (async, don't block initialization)
      this.requestInitialState().catch(error => {
        logMessage(
          `Initial state request failed (non-blocking): ${error instanceof Error ? error.message : String(error)}`,
        );
      });

      logMessage('Initialized successfully');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Initialization failed: ${errorMessage}`);

      // Reset initialization flag on failure
      this.isInitialized = false;

      logger.error('Initialization failed:', error);

      throw error;
    }
  }

  /**
   * Request initial state from background script with enhanced error handling
   */
  private async requestInitialState(): Promise<void> {
    const maxRetries = 3;
    let retryCount = 0;

    while (retryCount < maxRetries) {
      try {
        logMessage(`Requesting initial state from background (attempt ${retryCount + 1}/${maxRetries})...`);

        // First, get current connection status with timeout
        try {
          const statusResponse = await this.getCurrentConnectionStatus();
          if (statusResponse) {
            logMessage(
              `Initial connection status: ${statusResponse.status} (isConnected: ${statusResponse.isConnected})`,
            );
            // Cast status to ConnectionStatus type since background returns a string
            const connectionStatus = statusResponse.status as ConnectionStatus;
            this.handleConnectionStatusChange(connectionStatus, undefined);
          }
        } catch (statusError) {
          logMessage(
            `Failed to get initial connection status: ${statusError instanceof Error ? statusError.message : String(statusError)}`,
          );
          // Don't fail the entire initialization, continue with other operations
        }

        // Get server config
        try {
          const { relayErrors, ...config } = await this.getServerConfig();
          useConnectionStore.getState().setServerConfig(config);
          useConnectionStore.getState().setRelayErrors(relayErrors);
          logMessage('Initial server config loaded');
        } catch (configError) {
          logMessage(
            `Failed to get server config: ${configError instanceof Error ? configError.message : String(configError)}`,
          );
          // Use default config if loading fails
          useConnectionStore.getState().setServerConfig({
            uri: 'http://localhost:3006/sse',
            connectionType: 'sse',
          });
        }

        // Get available tools to populate initial state (force refresh to ensure fresh data)
        try {
          const tools = await this.getAvailableTools(useConnectionStore.getState().serverConfig.mode === 'local');
          logMessage(`Initial tools loaded: ${tools.length} tools`);
        } catch (toolsError) {
          logMessage(
            `Failed to get initial tools: ${toolsError instanceof Error ? toolsError.message : String(toolsError)}`,
          );
          // Continue without tools - they can be loaded later
        }

        logMessage('Initial state request completed successfully');
        return; // Success, exit retry loop
      } catch (error) {
        retryCount++;
        const errorMessage = error instanceof Error ? error.message : String(error);
        logMessage(`Initial state request attempt ${retryCount} failed: ${errorMessage}`);

        if (retryCount >= maxRetries) {
          logMessage(
            `All ${maxRetries} initial state request attempts failed. Continuing with degraded functionality.`,
          );

          // Don't throw: the client keeps working and later status messages fill the state in.
          logger.error('Could not load the initial state:', error);

          return;
        }

        // Wait before retry with exponential backoff
        const delay = Math.min(1000 * Math.pow(2, retryCount - 1), 5000);
        logMessage(`Retrying in ${delay}ms...`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  /**
   * Set up message listeners for various background script communications with enhanced error handling
   */
  private setupMessageListeners(): void {
    // Listen for connection status broadcasts coming from background script
    contextBridge.onMessage('connection:status-changed', message => {
      try {
        // Extract status from the payload (should now be properly structured)
        const { status, error, isConnected } = message.payload ?? {};

        // Log the raw message for debugging
        logMessage(`Received connection status message: ${JSON.stringify(message)}`);

        // Ensure we handle the status properly
        if (status) {
          logMessage(`Processing status: ${status}, error: ${error}, isConnected: ${isConnected}`);
          this.handleConnectionStatusChange(status, error);
        } else {
          logMessage(`Warning: No status in connection message payload. Received: ${JSON.stringify(message)}`);
        }
      } catch (error) {
        logMessage(
          `Error processing connection status message: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });

    // Listen for tool-list updates (broadcast by background when primitives change)
    contextBridge.onMessage('mcp:tool-update', message => {
      try {
        // Background broadcasts { payload: { tools: [...] } }; tolerate a bare array too.
        const payload = message.payload;
        const tools = Array.isArray(payload) ? payload : Array.isArray(payload?.tools) ? payload.tools : [];
        logMessage(`Received tool update: ${tools.length} tools`);
        this.handleToolUpdate(tools);
        useConnectionStore.getState().setRelayErrors(payload?.relayErrors ?? {});
      } catch (error) {
        logMessage(`Error processing tool update: ${error instanceof Error ? error.message : String(error)}`);
      }
    });

    // Listen for server config updates
    contextBridge.onMessage('mcp:server-config-updated', message => {
      try {
        const { config } = message.payload ?? {};
        if (config) {
          this.handleServerConfigUpdate(config);
        } else {
          logMessage(`Warning: No config in server config update message`);
        }
      } catch (error) {
        logMessage(`Error processing server config update: ${error instanceof Error ? error.message : String(error)}`);
      }
    });

    // Listen for heartbeat responses
    contextBridge.onMessage('mcp:heartbeat-response', message => {
      try {
        const { timestamp, isConnected } = message.payload ?? {};
        if (timestamp) {
          // Also update connection status based on heartbeat
          if (typeof isConnected === 'boolean') {
            const currentStatus = useConnectionStore.getState().status;
            const expectedStatus = isConnected ? 'connected' : 'disconnected';

            if (currentStatus !== expectedStatus) {
              logMessage(`Heartbeat indicates status should be ${expectedStatus}, updating from ${currentStatus}`);
              this.handleConnectionStatusChange(expectedStatus);
            }
          }
        } else {
          logMessage(`Warning: No timestamp in heartbeat response`);
        }
      } catch (error) {
        logMessage(`Error processing heartbeat response: ${error instanceof Error ? error.message : String(error)}`);
      }
    });

    logMessage('Message listeners configured successfully');
  }

  /**
   * Handle connection status changes from background script
   */
  private handleConnectionStatusChange(status: ConnectionStatus, error?: string): void {
    const store = useConnectionStore.getState();

    logMessage(`Connection status changed to: ${status}${error ? ` (${error})` : ''}`);

    switch (status) {
      case 'connected':
        store.setConnected();

        // Automatically fetch tools when connected. The relay would ask every remote server again on each
        // status message, so there the background's list is used; it sends every change by itself.
        this.getAvailableTools(store.serverConfig.mode === 'local')
          .then(tools => {
            logMessage(`Auto-fetched ${tools.length} tools after connection`);
          })
          .catch(error => {
            logMessage(
              `Failed to auto-fetch tools after connection: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
        break;
      case 'reconnecting':
        store.startReconnecting();
        break;
      case 'error':
        store.setDisconnected(error ?? 'Unknown connection error');
        break;
      case 'disconnected':
      default:
        store.setDisconnected(error);
    }
  }

  /**
   * Handle tool updates from background script
   */
  private handleToolUpdate(tools: any[]): void {
    logMessage(`Received tool update with ${tools.length} tools`);

    // Normalize tool data to ensure consistent schema
    const normalizedTools = tools.map(tool => ({
      name: tool.name,
      description: tool.description || '',
      input_schema: tool.input_schema || tool.schema || {},
      // Legacy support
      schema: typeof tool.schema === 'string' ? tool.schema : JSON.stringify(tool.input_schema || {}),
    }));

    useToolStore.getState().setAvailableTools(normalizedTools);
  }

  /**
   * Handle server config updates from background script
   */
  private handleServerConfigUpdate(config: Partial<ServerConfig>): void {
    logMessage('Server config updated from background');
    useConnectionStore.getState().setServerConfig(config);
  }

  /**
   * Start heartbeat to maintain connection awareness
   */
  private startHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }

    this.heartbeatInterval = window.setInterval(() => {
      this.sendHeartbeat().catch(error => {
        logMessage(`Heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, this.HEARTBEAT_INTERVAL);

    logMessage('Heartbeat started');
  }

  /**
   * Send heartbeat to background script
   */
  private async sendHeartbeat(): Promise<void> {
    try {
      await contextBridge.sendMessage('background', 'mcp:heartbeat', { timestamp: Date.now() }, { timeout: 5000 });
    } catch (error) {
      // Heartbeat failure might indicate connection issues
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Heartbeat failed: ${errorMessage}`);

      // Don't automatically change connection status on heartbeat failure
      // Let the background script handle connection status updates
    }
  }

  /* ------------------------------------------------------------------ */
  /* Public API wrappers                                                */
  /* ------------------------------------------------------------------ */

  /**
   * Call a tool on the MCP server with enhanced error handling and validation
   */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<any> {
    if (!this.isInitialized) {
      throw new Error('McpClient not initialized');
    }

    if (!toolName || typeof toolName !== 'string') {
      throw new Error('Tool name is required and must be a string');
    }

    // Meta-tools (get_tool_schema / tool_lookup) resolve entirely client-side
    // from the tool store — no MCP server needed. Intercept BEFORE the
    // connection guard and BEFORE contextBridge so they work offline and never
    // reach the background/MCP proxy. Same result shape as a real tool call.
    if (META_TOOLS.has(toolName)) {
      logMessage(`Handling meta-tool locally: ${toolName}`);
      return runMetaTool(toolName, args || {});
    }

    const connectionStore = useConnectionStore.getState();
    if (connectionStore.status !== 'connected') {
      throw new Error(
        `Not connected to MCP server. Current status: ${connectionStore.status}. Please check your connection.`,
      );
    }

    logMessage(`Calling tool: ${toolName} with args: ${JSON.stringify(args)}`);

    const adapterName = 'aistudio';
    // User setting; the background applies it to the MCP request, and we wait a little longer for the reply.
    const timeoutMs = useUIStore.getState().toolCallTimeoutSec * 1000;

    try {
      const result = await contextBridge.sendMessage(
        'background',
        'mcp:call-tool',
        { toolName, args, adapterName, timeoutMs },
        // Never auto-retry: tool calls are not idempotent (a failed call may still have run on the
        // server), and a retried timeout would run the tool again. The orchestrator decides.
        { timeout: timeoutMs + 5_000, retries: 0 },
      );

      logMessage(`Tool call successful: ${toolName}`);

      // Tool errors usually come back as RESOLVED results (proxy: isError:true), not thrown errors —
      // append the schema hint here too so the model can self-correct.
      this.appendSchemaHint(toolName, result);

      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Tool call failed: ${toolName} - ${errorMessage}`);

      // Check if this is a connection-related error
      if (this.isConnectionError(errorMessage)) {
        logMessage(`Tool call failed due to connection issue, updating connection status`);
        connectionStore.setDisconnected(`Tool call failed: ${errorMessage}`);
      }

      // Schema-on-error: if this looks like a validation error and we know the
      // tool's schema client-side, append it so the model can self-correct.
      const failedTool = useToolStore.getState().availableTools.find(x => x.name === toolName);
      if (failedTool && SCHEMA_HINT_TRIGGER.test(errorMessage)) {
        throw new Error(
          `${errorMessage}\n\nExpected input_schema for ${toolName}:\n` +
            JSON.stringify(failedTool.input_schema, null, 2),
        );
      }

      throw error;
    }
  }

  /**
   * Mutates an error-looking RESOLVED tool result to append the tool's
   * input_schema. Legit content results never match both the error shape and the
   * validation wording.
   */
  private appendSchemaHint(toolName: string, result: any): void {
    const item = Array.isArray(result?.content)
      ? result.content.find((c: any) => c?.type === 'text' && typeof c.text === 'string')
      : undefined;
    if (!item) return;
    const text: string = item.text;
    const looksLikeError = result?.isError === true || text.startsWith('Error') || text.startsWith(`${toolName} `);
    if (!looksLikeError || text.length > 600 || text.includes('Expected input_schema')) return;
    if (!SCHEMA_HINT_TRIGGER.test(text)) return;
    const tool = useToolStore.getState().availableTools.find(t => t.name === toolName);
    if (!tool) return;
    item.text = `${text}\n\nExpected input_schema for ${toolName}:\n${JSON.stringify(tool.input_schema, null, 2)}`;
  }

  /**
   * Check if an error message indicates a connection problem
   */
  private isConnectionError(errorMessage: string): boolean {
    const connectionErrorPatterns = [
      // Not /timeout/: a tool that exceeds its time limit says nothing about the connection
      // (the background's own health check reports real drops).
      /connection refused/i,
      /econnrefused/i,
      /network ?error/i,
      /server unavailable/i,
      /could not connect/i,
      /connection failed/i,
      /transport error/i,
      /fetch failed/i,
      /chrome runtime error/i,
    ];

    return connectionErrorPatterns.some(pattern => pattern.test(errorMessage));
  }

  /**
   * Retrieve the list of available tools with enhanced caching and validation
   */
  async getAvailableTools(forceRefresh = false): Promise<any[]> {
    if (!this.isInitialized) {
      throw new Error('McpClient not initialized');
    }

    logMessage(`Getting available tools (forceRefresh: ${forceRefresh})`);

    try {
      const tools = await contextBridge.sendMessage(
        'background',
        'mcp:get-tools',
        { forceRefresh },
        { timeout: 20_000 }, // the relay may wait up to 15s for a slow server
      );

      // Validate and normalize tools
      const validatedTools = Array.isArray(tools) ? tools : [];
      const normalizedTools = validatedTools.map(tool => ({
        name: tool.name,
        description: tool.description || '',
        input_schema: tool.input_schema || tool.schema || {},
        // Legacy support
        schema: typeof tool.schema === 'string' ? tool.schema : JSON.stringify(tool.input_schema || {}),
      }));

      // Update store for consumers
      useToolStore.getState().setAvailableTools(normalizedTools);

      logMessage(`Retrieved ${normalizedTools.length} tools`);
      return normalizedTools;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to get available tools: ${errorMessage}`);
      throw error;
    }
  }

  /**
   * Force a reconnect to the MCP SSE endpoint with enhanced state management
   */
  async forceReconnect(): Promise<boolean> {
    if (!this.isInitialized) {
      throw new Error('McpClient not initialized');
    }

    logMessage('Force reconnect requested');

    const connectionStore = useConnectionStore.getState();

    try {
      // Set reconnecting state
      connectionStore.startReconnecting();

      const response = await contextBridge.sendMessage(
        'background',
        'mcp:force-reconnect',
        {},
        { timeout: 25_000 }, // Increased timeout for reconnection
      );

      const isConnected = response?.isConnected ?? false;

      if (isConnected) {
        connectionStore.setConnected();
        logMessage('Force reconnect successful');

        // Refresh tools after successful reconnection
        try {
          await this.getAvailableTools(true);
          logMessage('Tools refreshed after successful reconnection');
        } catch (toolError) {
          logMessage(
            `Failed to refresh tools after reconnect: ${toolError instanceof Error ? toolError.message : String(toolError)}`,
          );
          // Don't fail the reconnection just because tool refresh failed
        }
      } else {
        const errorMsg = response?.error || 'Reconnect attempt failed';
        connectionStore.setDisconnected(errorMsg);
        logMessage(`Force reconnect failed: ${errorMsg}`);
      }

      return isConnected;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      connectionStore.setDisconnected(`Reconnect failed: ${errorMessage}`);
      logMessage(`Force reconnect error: ${errorMessage}`);

      throw error;
    }
  }

  /**
   * Force an immediate connection status check
   */
  async forceConnectionStatusCheck(): Promise<void> {
    if (!this.isInitialized) {
      throw new Error('McpClient not initialized');
    }

    logMessage('Forcing immediate connection status check');

    try {
      const statusResponse = await this.getCurrentConnectionStatus();
      if (statusResponse) {
        logMessage(
          `Immediate connection status: ${statusResponse.status} (isConnected: ${statusResponse.isConnected})`,
        );
        const connectionStatus = statusResponse.status as ConnectionStatus;
        this.handleConnectionStatusChange(connectionStatus, undefined);
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to get immediate connection status: ${errorMessage}`);
      // Don't throw - this is a best-effort check
    }
  }

  /**
   * Fetch current server configuration from background storage
   */
  async getServerConfig(): Promise<GetServerConfigResponse> {
    if (!this.isInitialized) {
      throw new Error('McpClient not initialized');
    }

    logMessage('Getting server config');

    try {
      const config = await contextBridge.sendMessage('background', 'mcp:get-server-config', {}, { timeout: 5_000 });

      logMessage('Server config retrieved successfully');
      return config;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to get server config: ${errorMessage}`);
      throw error;
    }
  }

  /**
   * Get current connection status from background script
   */
  async getCurrentConnectionStatus(): Promise<{ status: string; isConnected: boolean; timestamp: number }> {
    if (!this.isInitialized) {
      throw new Error('McpClient not initialized');
    }

    logMessage('Getting current connection status');

    try {
      const statusResponse = await contextBridge.sendMessage(
        'background',
        'mcp:get-connection-status',
        {},
        { timeout: 5_000 },
      );

      logMessage(`Current connection status retrieved: ${statusResponse.status}`);
      return statusResponse;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to get current connection status: ${errorMessage}`);
      throw error;
    }
  }

  /**
   * Update server configuration in background storage
   */
  async updateServerConfig(config: Partial<ServerConfig>): Promise<boolean> {
    if (!this.isInitialized) {
      throw new Error('McpClient not initialized');
    }

    try {
      const response = await contextBridge.sendMessage(
        'background',
        'mcp:update-server-config',
        { config },
        { timeout: 15_000 }, // Increased timeout for reconnection process
      );

      const success = !!response?.success;

      if (success) {
        // Update local store
        useConnectionStore.getState().setServerConfig(config);
        logMessage('Server config updated successfully');
      } else {
        logMessage('Server config update failed');
      }

      return success;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to update server config: ${errorMessage}`);
      throw error;
    }
  }

  /**
   * Check if client is properly initialized
   */
  isReady(): boolean {
    return this.isInitialized;
  }

  /* ------------------------------------------------------------------ */
  /* Singleton helper                                                   */
  /* ------------------------------------------------------------------ */
  public static getInstance(): McpClient {
    if (!McpClient.instance) {
      McpClient.instance = new McpClient();
    }
    return McpClient.instance;
  }
}

// Export the singleton for app-wide use
export const mcpClient = McpClient.getInstance();
