/**
 * MCP relay client: the user's own MCP servers, reached through a GeminiMCPRelay instance.
 *
 * The relay is stateless. Every request carries the server's address and headers, and the relay connects to
 * that server for the duration of the request:
 *   GET  /v1/mcp/tools  `X-MCP-Servers: base64(JSON { name: { url, type, headers } })` -> { tools: [...] }
 *   POST /v1/mcp/call   { server, tool, arguments, timeout } -> { isError, result | error }
 *
 * Tools are listed one server at a time: the relay renames tools that several listed servers share, and it
 * leaves out unreachable servers without saying so. Here every tool is called `<server>.<tool>`, like the
 * local proxy does.
 */
import type { RelayConfig, RelayServer } from '../../../pages/content/src/types/stores';

export interface RelayTool {
  name: string;
  description: string;
  input_schema: unknown;
  schema: string;
}

export interface RelayToolList {
  tools: RelayTool[];
  /** Server name -> why it has no tools. */
  errors: Record<string, string>;
}

/** Below the 20s limit of a forced reconnect, which waits for the tool list. */
const LIST_TIMEOUT_MS = 15_000;
const HEALTH_TIMEOUT_MS = 8_000;
/** The relay is a remote server: a recent answer counts as healthy instead of asking every 15s. */
const HEALTH_MAX_AGE_MS = 60_000;
/** Before a tool call the answer must be this fresh, so that a dead relay is noticed before the tool is sent. */
const PRE_CALL_HEALTH_MAX_AGE_MS = 5_000;
const RELAY_MAX_TIMEOUT_SEC = 660;
/** Connecting to the MCP server is not part of the relay's own tool timeout. */
const CALL_OVERHEAD_MS = 4_000;

const NAME_RE = /^[\w-]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isHttpUrl = (value: string): boolean => {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
};

/** Settings from storage or from a page, with anything malformed dropped. */
export function normalizeRelayConfig(value: unknown): RelayConfig {
  const raw = isRecord(value) ? value : {};
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const names = new Set<string>();
  const servers: RelayServer[] = [];
  for (const item of Array.isArray(raw.servers) ? raw.servers : []) {
    if (!isRecord(item)) continue;
    const name = text(item.name);
    const url = text(item.url);
    if (!NAME_RE.test(name) || names.has(name) || !isHttpUrl(url)) continue;
    names.add(name);
    const headers = Object.entries(isRecord(item.headers) ? item.headers : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    );
    servers.push({
      name,
      url,
      type: item.type === 'sse' ? 'sse' : 'http',
      headers: Object.fromEntries(headers),
      enabled: item.enabled !== false,
    });
  }
  return { url: text(raw.url).replace(/\/+$/, ''), apiKey: text(raw.apiKey), servers };
}

function toBase64(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const serverPayload = ({ url, type, headers }: RelayServer) => ({ url, type, headers });

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await response.json();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

function describeHttpError(response: Response, body: Record<string, unknown> | null): string {
  if (response.status === 401 || response.status === 403)
    return `The MCP relay rejected the API key (${response.status})`;
  const detail = typeof body?.detail === 'string' ? `: ${body.detail}` : '';
  return `The MCP relay answered ${response.status}${detail}`;
}

export class RelayClient {
  private config: RelayConfig = normalizeRelayConfig(null);
  private list: RelayToolList | null = null;
  private listInFlight: Promise<RelayToolList> | null = null;
  private healthyAt = 0;

  constructor(
    /** Called when a call finds out that the relay itself is gone. */
    private readonly onDropped: () => void = () => {},
  ) {}

  setConfig(config: RelayConfig): void {
    this.config = config;
    this.list = null;
    this.listInFlight = null;
    this.healthyAt = 0;
  }

  /** Why servers of the last list have no tools. */
  get errors(): Record<string, string> {
    return this.list?.errors ?? {};
  }

  private request(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const headers = new Headers(init.headers);
    // Only the relay gets its key, never the MCP servers behind it.
    if (this.config.apiKey) headers.set('X-MCP-API-Key', this.config.apiKey);
    return fetch(`${this.config.url}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  }

  /** Throws unless the relay answers. Without servers in the request it answers at once, contacting nobody. */
  async connect(maxAgeMs = 0): Promise<void> {
    const config = this.config;
    if (!config.url) throw new Error('Enter the MCP relay address');
    if (!isHttpUrl(config.url)) throw new Error('The MCP relay address must start with http:// or https://');
    if (Date.now() - this.healthyAt < maxAgeMs) return;

    let response: Response;
    try {
      response = await this.request('/v1/mcp/tools', {}, HEALTH_TIMEOUT_MS);
    } catch {
      this.healthyAt = 0;
      throw new Error('The MCP relay does not answer. Check its address');
    }
    const body = await readJson(response);
    if (!response.ok || !Array.isArray(body?.tools)) {
      this.healthyAt = 0;
      throw new Error(response.ok ? 'There is no MCP relay at this address' : describeHttpError(response, body));
    }
    if (config === this.config) this.healthyAt = Date.now();
  }

  isHealthy(): Promise<boolean> {
    return this.connect(HEALTH_MAX_AGE_MS).then(
      () => true,
      () => false,
    );
  }

  /** The tools of all enabled servers. Requests made while one is running share it. */
  async getTools(forceRefresh = false): Promise<RelayToolList> {
    if (!forceRefresh && this.list) return this.list;
    if (this.listInFlight) return this.listInFlight;
    const config = this.config;
    const request = this.fetchTools(config.servers.filter(s => s.enabled)).then(list => {
      if (config === this.config) this.list = list;
      return list;
    });
    this.listInFlight = request;
    try {
      return await request;
    } finally {
      if (this.listInFlight === request) this.listInFlight = null;
    }
  }

  private async fetchTools(servers: RelayServer[]): Promise<RelayToolList> {
    const results = await Promise.all(
      servers.map(async server => {
        try {
          return { server, tools: await this.fetchServerTools(server), error: null };
        } catch (error) {
          return { server, tools: [], error: error instanceof Error ? error.message : String(error) };
        }
      }),
    );
    return {
      tools: results.flatMap(r => r.tools),
      errors: Object.fromEntries(results.flatMap(r => (r.error ? [[r.server.name, r.error]] : []))),
    };
  }

  private async fetchServerTools(server: RelayServer): Promise<RelayTool[]> {
    let response: Response;
    try {
      const header = toBase64(JSON.stringify({ [server.name]: serverPayload(server) }));
      response = await this.request('/v1/mcp/tools', { headers: { 'X-MCP-Servers': header } }, LIST_TIMEOUT_MS);
    } catch (error) {
      throw new Error(
        error instanceof DOMException && error.name === 'TimeoutError'
          ? `No answer within ${LIST_TIMEOUT_MS / 1000}s`
          : 'The MCP relay does not answer',
      );
    }
    const body = await readJson(response);
    if (!response.ok || !Array.isArray(body?.tools)) throw new Error(describeHttpError(response, body));
    const tools = body.tools.filter(isRecord).filter(t => typeof t.name === 'string');
    if (tools.length === 0) throw new Error('No tools. Check the URL, the type and the headers');
    return tools.map(tool => {
      const inputSchema = isRecord(tool.parameters) ? tool.parameters : {};
      return {
        name: `${server.name}.${tool.name}`,
        description: typeof tool.description === 'string' ? tool.description : '',
        input_schema: inputSchema,
        schema: JSON.stringify(inputSchema),
      };
    });
  }

  /**
   * Runs `<server>.<tool>` once and returns an MCP tool result.
   *
   * "Not connected to MCP server" in an error means the tool certainly did not run: the page then waits and
   * runs it again. When that is not certain, the wording must not look like a connection error.
   */
  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 60_000) {
    const dot = name.indexOf('.');
    const tool = name.slice(dot + 1);
    const server = this.config.servers.find(s => s.enabled && s.name === name.slice(0, Math.max(dot, 0)));
    if (!server) throw new Error(`Unknown tool "${name}": no enabled MCP server has it. The tool did not run.`);

    try {
      await this.connect(PRE_CALL_HEALTH_MAX_AGE_MS);
    } catch (error) {
      this.onDropped();
      throw new Error(`Not connected to MCP server: ${error instanceof Error ? error.message : String(error)}`);
    }

    let response: Response;
    let body: Record<string, unknown> | null;
    try {
      response = await this.request(
        '/v1/mcp/call',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            server: { name: server.name, ...serverPayload(server) },
            tool,
            arguments: args,
            timeout: Math.min(timeoutMs / 1000, RELAY_MAX_TIMEOUT_SEC),
          }),
        },
        timeoutMs + CALL_OVERHEAD_MS,
      );
      body = await readJson(response);
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      throw new Error(
        timedOut
          ? `Tool "${name}" timed out after ${Math.round(timeoutMs / 1000)}s. It may still be running.`
          : `The MCP relay broke off during the call of "${name}". The tool may or may not have run.`,
      );
    }

    // A 502 from the relay itself has a JSON body; one from a web server in front of it proves nothing.
    if (response.status === 502 && typeof body?.detail === 'string') {
      throw new Error(`Not connected to MCP server "${server.name}": the relay could not reach it`);
    }
    if (!response.ok || !body || !('isError' in body)) {
      const refused = response.status >= 400 && response.status < 500;
      throw new Error(
        `${describeHttpError(response, body)}. ${refused ? 'The tool did not run.' : 'The tool may or may not have run.'}`,
      );
    }
    this.healthyAt = Date.now();
    const isError = body.isError === true;
    const value = isError ? body.error : body.result;
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
    return { content: [{ type: 'text', text }], isError };
  }
}
