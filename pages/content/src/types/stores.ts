export type ConnectionType = 'sse' | 'websocket' | 'streamable-http';

export interface ServerConfig {
  uri: string;
  connectionType: ConnectionType;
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
