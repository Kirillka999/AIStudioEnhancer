export type ConnectionType = 'sse' | 'websocket' | 'streamable-http';

/** Where the tools come from: the local proxy, or the user's own servers through an MCP relay. */
export type McpMode = 'local' | 'relay';

export interface RelayServer {
  /** Unique; letters, digits, `_` and `-`. Its tools are called `<name>.<tool>`. */
  name: string;
  url: string;
  type: 'http' | 'sse';
  headers: Record<string, string>;
  enabled: boolean;
}

export interface RelayConfig {
  url: string;
  /** Optional; sent to the relay only. */
  apiKey: string;
  servers: RelayServer[];
}

export interface ServerConfig {
  mode: McpMode;
  /** The local server; kept while the relay is used. */
  uri: string;
  connectionType: ConnectionType;
  relay: RelayConfig;
}

export type ConnectionStatus = 'connected' | 'disconnected' | 'connecting' | 'error' | 'reconnecting';

export interface Tool {
  name: string;
  description: string;
  /** `input_schema` as a JSON string. */
  schema?: any;
  input_schema: any;
}

/** Settings that shape the System Instructions text. */
export interface UserPreferences {
  customInstructions: string;
  customInstructionsEnabled: boolean;
  promptMode: 'full' | 'compact';
}
