import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type { ConnectionStatus, ServerConfig } from '../types/stores';
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('useConnectionStore');

interface ConnectionState {
  status: ConnectionStatus;
  serverConfig: ServerConfig;
  /** MCP relay only: server name -> why it has no tools. */
  relayErrors: Record<string, string>;
  error: string | null;
  isReconnecting: boolean;

  setServerConfig: (config: Partial<ServerConfig>) => void;
  setRelayErrors: (errors: Record<string, string>) => void;
  setConnected: () => void;
  setDisconnected: (error?: string) => void;
  startReconnecting: () => void;
}

export const useConnectionStore = create<ConnectionState>()(
  devtools(
    (set, get) => ({
      status: 'disconnected',
      // Placeholder until the background sends the saved configuration.
      serverConfig: {
        mode: 'local',
        uri: 'http://localhost:3006/sse',
        connectionType: 'sse',
        relay: { url: '', apiKey: '', servers: [] },
      },
      relayErrors: {},
      error: null,
      isReconnecting: false,

      setServerConfig: config => {
        set(state => ({ serverConfig: { ...state.serverConfig, ...config } }));
        logger.debug('Server config updated'); // not its value: it can hold API keys
      },

      setRelayErrors: errors => set({ relayErrors: errors }),

      setConnected: () => {
        set({ status: 'connected', error: null, isReconnecting: false });
        logger.debug('Connected');
      },

      setDisconnected: error => {
        set(state => ({
          status: error ? 'error' : 'disconnected',
          error: error || state.error, // keep the last error if no new one was given
          isReconnecting: false,
        }));
        logger.debug(`Disconnected. ${error ? 'Error: ' + error : ''}`);
      },

      startReconnecting: () => {
        if (get().status === 'connected') return;
        set({ isReconnecting: true, status: 'reconnecting' });
        logger.debug('Reconnecting...');
      },
    }),
    { name: 'ConnectionStore', store: 'connection' },
  ),
);
