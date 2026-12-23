/**
 * Client for the local MCP server (usually the proxy from README.md). It has the same methods as `RelayClient`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WebSocketClientTransport } from '@modelcontextprotocol/sdk/client/websocket.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker';
import type { ConnectionType, Tool } from '../../../pages/content/src/types/stores';

const CONNECT_TIMEOUT_MS = 30_000;
const PING_TIMEOUT_MS = 8_000;

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function createTransport(uri: string, type: ConnectionType): Transport {
  const url = new URL(uri);
  if (/^wss?:$/.test(url.protocol) !== (type === 'websocket')) {
    throw new Error('A WebSocket address starts with ws:// or wss://, any other with http:// or https://');
  }
  if (type === 'websocket') return new WebSocketClientTransport(url);
  if (type === 'streamable-http') return new StreamableHTTPClientTransport(url);
  return new SSEClientTransport(url);
}

export class LocalClient {
  private uri = '';
  private type: ConnectionType = 'sse';
  /** Set only while connected. */
  private client: Client | null = null;
  private connectedTo = '';
  private connecting: Promise<void> | null = null;
  private callsInFlight = 0;

  constructor(
    /** Called when the connection is lost, but not after `disconnect()`. */
    private readonly onDropped: () => void = () => {},
  ) {}

  /** Used by the next `connect()`. */
  setConfig(uri: string, type: ConnectionType): void {
    this.uri = uri;
    this.type = type;
  }

  /** Does nothing if already connected to the configured address. */
  async connect(): Promise<void> {
    // One attempt at a time. The one in progress may be for another address, so check only afterwards.
    while (this.connecting) await this.connecting.catch(() => {});
    if (this.client && this.connectedTo === `${this.type} ${this.uri}`) return;
    this.connecting = this.open(this.uri, this.type);
    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  private async open(uri: string, type: ConnectionType): Promise<void> {
    await this.disconnect();
    const client = new Client(
      { name: 'AIStudioEnhancer', version: '1.0.0' },
      // The extension CSP forbids eval; the SDK's default validator compiles schemas with new Function.
      { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`No answer within ${CONNECT_TIMEOUT_MS / 1000}s`)),
          CONNECT_TIMEOUT_MS,
        );
      });
      await Promise.race([client.connect(createTransport(uri, type)), timeout]);
    } catch (error) {
      await client.close().catch(() => {});
      // The SDK has only the browser's event here, which says nothing.
      throw errorText(error).startsWith('WebSocket error') ? new Error('WebSocket connection failed') : error;
    } finally {
      clearTimeout(timer);
    }
    // Only a WebSocket notices by itself that the server went away.
    client.onclose = () => {
      if (this.client !== client) return;
      this.client = null;
      this.onDropped();
    };
    this.client = client;
    this.connectedTo = `${type} ${uri}`;
  }

  async disconnect(): Promise<void> {
    const client = this.client;
    this.client = null;
    await client?.close().catch(() => {});
  }

  /** Asks the server. A dead connection is closed, so that the next `connect()` makes a new one. */
  async isHealthy(): Promise<boolean> {
    const client = this.client;
    if (!client) return false;
    try {
      await client.ping({ timeout: PING_TIMEOUT_MS });
      return true;
    } catch (error) {
      if (error instanceof McpError) {
        // An error from the server is an answer too (older proxies do not know `ping`).
        if (error.code !== ErrorCode.RequestTimeout && error.code !== ErrorCode.ConnectionClosed) return true;
        // A server may be too busy with a tool to answer. If the connection is dead, the call fails by itself.
        if (error.code === ErrorCode.RequestTimeout && this.callsInFlight > 0) return true;
      }
      if (this.client === client) await this.disconnect();
      return false;
    }
  }

  /** Connects if needed. After a failed request, checks whether the connection was lost. */
  private async request<T>(send: (client: Client) => Promise<T>): Promise<T> {
    try {
      await this.connect();
    } catch (error) {
      // The page relies on this wording: nothing was sent, so a tool call may be repeated.
      throw new Error(`Not connected to MCP server: ${errorText(error)}`);
    }
    if (!this.client) throw new Error('Not connected to MCP server');
    try {
      return await send(this.client);
    } catch (error) {
      if (!(await this.isHealthy())) this.onDropped();
      throw error;
    }
  }

  async getTools(): Promise<Tool[]> {
    return this.request(async client => {
      if (!client.getServerCapabilities()?.tools) return [];
      const { tools } = await client.listTools();
      return tools.map(t => ({ name: t.name, description: t.description ?? '', input_schema: t.inputSchema }));
    });
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    this.callsInFlight++;
    try {
      return await this.request(client =>
        client.callTool({ name, arguments: args }, undefined, timeoutMs ? { timeout: timeoutMs } : undefined),
      );
    } finally {
      this.callsInFlight--;
    }
  }
}
