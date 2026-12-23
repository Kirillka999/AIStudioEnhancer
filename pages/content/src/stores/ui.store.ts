import { create } from 'zustand';
import { createJSONStorage, devtools, persist } from 'zustand/middleware';
import type { UserPreferences } from '../types/stores';
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('useUIStore');

const STORAGE_KEY = 'aistudio-enhancer-ui-store';

interface UIState {
  preferences: UserPreferences;
  mcpEnabled: boolean; // Separate MCP toggle state that persists across page refreshes
  messageQueuesEnabled: boolean; // Toggle for message queueing while generating or running tools
  blockAbTestsEnabled: boolean; // Prevent AI Studio from opting GenerateContent requests into inline A/B voting
  blockWinterEffectsEnabled: boolean; // Hide AI Studio's seasonal ice/snow overlays on the prompt box
  /** How long tool calls wait for an unreachable MCP server before Gemini is told they failed. */
  mcpUnreachableTimeoutSec: number;
  /** Max run time of one MCP tool call before it fails with a timeout. */
  toolCallTimeoutSec: number;
  quoteSelectionEnabled: boolean; // Show floating Quote button when selecting text in chat turns
  typeAnywhereEnabled: boolean; // Send typing and pasting to the prompt when no text field is focused
  customSttEnabled: boolean; // Replace AI Studio mic button with custom WebSocket STT
  customSttServerUrl: string; // Base URL or WS URL of custom STT server
  customSttApiKey: string; // API key sent as api_key query param

  setMCPEnabled: (enabled: boolean, reason?: string) => void;
  setMessageQueuesEnabled: (enabled: boolean) => void;
  setBlockAbTestsEnabled: (enabled: boolean) => void;
  setBlockWinterEffectsEnabled: (enabled: boolean) => void;
  setMcpUnreachableTimeoutSec: (seconds: number) => void;
  setToolCallTimeoutSec: (seconds: number) => void;
  setQuoteSelectionEnabled: (enabled: boolean) => void;
  setTypeAnywhereEnabled: (enabled: boolean) => void;
  setCustomSttEnabled: (enabled: boolean) => void;
  setCustomSttConfig: (config: { serverUrl?: string; apiKey?: string }) => void;
}

const initialState = {
  preferences: {
    customInstructions: '',
    customInstructionsEnabled: false,
    promptMode: 'compact', // the token-efficient generator
  } as UserPreferences,
  mcpEnabled: true, // Default to enabled - user must explicitly disable MCP
  messageQueuesEnabled: true, // Default to enabled - user can toggle off in Run settings
  blockAbTestsEnabled: true, // Default to enabled - prevent random inline A/B preference tests
  blockWinterEffectsEnabled: true,
  mcpUnreachableTimeoutSec: 60,
  toolCallTimeoutSec: 30,
  quoteSelectionEnabled: true, // Default to enabled - show floating Quote button on chat text selection
  typeAnywhereEnabled: true,
  customSttEnabled: false,
  customSttServerUrl: '',
  customSttApiKey: '',
};

export const useUIStore = create<UIState>()(
  devtools(
    persist(
      set => ({
        ...initialState,

        setMCPEnabled: (enabled: boolean, reason?: string) => {
          set({ mcpEnabled: enabled });

          logger.debug(`MCP toggle set to ${enabled}. Reason: ${reason || 'user action'}`);
        },

        setMessageQueuesEnabled: (enabled: boolean) => {
          set({ messageQueuesEnabled: enabled });
          logger.debug(`Message queues toggle set to ${enabled}`);
        },

        setBlockAbTestsEnabled: (enabled: boolean) => {
          set({ blockAbTestsEnabled: enabled });
          logger.debug(`Block A/B tests toggle set to ${enabled}`);
        },

        setBlockWinterEffectsEnabled: (enabled: boolean) => {
          set({ blockWinterEffectsEnabled: enabled });
        },

        setMcpUnreachableTimeoutSec: (seconds: number) => {
          const value = Number.isFinite(seconds) ? Math.min(3600, Math.max(0, Math.round(seconds))) : 60;
          set({ mcpUnreachableTimeoutSec: value });
        },

        setToolCallTimeoutSec: (seconds: number) => {
          const value = Number.isFinite(seconds) ? Math.min(3600, Math.max(5, Math.round(seconds))) : 30;
          set({ toolCallTimeoutSec: value });
        },

        setQuoteSelectionEnabled: (enabled: boolean) => {
          set({ quoteSelectionEnabled: enabled });
          logger.debug(`Quote selection toggle set to ${enabled}`);
        },

        setTypeAnywhereEnabled: (enabled: boolean) => {
          set({ typeAnywhereEnabled: enabled });
        },

        setCustomSttEnabled: (enabled: boolean) => {
          set({ customSttEnabled: enabled });
          logger.debug(`Custom STT toggle set to ${enabled}`);
        },

        setCustomSttConfig: (config: { serverUrl?: string; apiKey?: string }) => {
          set(state => ({
            customSttServerUrl: config.serverUrl !== undefined ? config.serverUrl : state.customSttServerUrl,
            customSttApiKey: config.apiKey !== undefined ? config.apiKey : state.customSttApiKey,
          }));
          logger.debug('Custom STT config updated');
        },
      }),
      {
        name: STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
        partialize: state => ({
          preferences: state.preferences,
          mcpEnabled: state.mcpEnabled, // Persist MCP toggle state across page refreshes
          messageQueuesEnabled: state.messageQueuesEnabled,
          blockAbTestsEnabled: state.blockAbTestsEnabled,
          blockWinterEffectsEnabled: state.blockWinterEffectsEnabled,
          mcpUnreachableTimeoutSec: state.mcpUnreachableTimeoutSec,
          toolCallTimeoutSec: state.toolCallTimeoutSec,
          quoteSelectionEnabled: state.quoteSelectionEnabled,
          typeAnywhereEnabled: state.typeAnywhereEnabled,
          customSttEnabled: state.customSttEnabled,
          customSttServerUrl: state.customSttServerUrl,
          customSttApiKey: state.customSttApiKey,
        }),
        // Deep-merge preferences so newly-added keys (e.g. promptMode)
        // fall back to their defaults for users whose persisted blob predates them.
        // Zustand's default merge is shallow and would replace the whole preferences
        // object, dropping any key the persisted blob doesn't contain.
        merge: (persisted, current) => {
          const p = (persisted ?? {}) as Partial<UIState>;
          return {
            ...current,
            ...p,
            preferences: { ...current.preferences, ...(p.preferences ?? {}) },
          };
        },
      },
    ),
    { name: 'UIStore', store: 'ui' },
  ),
);

// Every change saves all settings, so a tab with old values would undo the changes made in another tab.
window.addEventListener('storage', e => {
  if (e.key === STORAGE_KEY) void useUIStore.persist.rehydrate();
});
