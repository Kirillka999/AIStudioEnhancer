import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { getKnownTools, getToolEnablementState, saveKnownTools, saveToolEnablementState } from '../utils/storage';
import { resolveEnablement } from './toolEnablement';
import type { Tool } from '../types/stores';
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('useToolStore');

interface ToolState {
  availableTools: Tool[];
  enabledTools: Set<string>; // names of enabled tools
  isLoadingEnablement: boolean;

  setAvailableTools: (tools: Tool[]) => void;
  enableTool: (toolName: string) => void;
  disableTool: (toolName: string) => void;
  enableAllTools: () => void;
  disableAllTools: () => void;
  isToolEnabled: (toolName: string) => boolean;
  loadToolEnablementState: () => Promise<void>;
}

export const useToolStore = create<ToolState>()(
  devtools(
    (set, get) => ({
      availableTools: [],
      enabledTools: new Set(),
      isLoadingEnablement: false,

      setAvailableTools: (tools: Tool[]) => {
        set({ availableTools: tools });
        logger.debug('[ToolStore] Available tools updated:', tools);

        // Load tool enablement state from storage
        get().loadToolEnablementState();
      },

      enableTool: (toolName: string) => {
        set(state => {
          const newEnabledTools = new Set([...state.enabledTools, toolName]);
          // Save to storage asynchronously
          saveToolEnablementState(newEnabledTools).catch(error =>
            logger.error('[ToolStore] Failed to save tool enablement state:', error),
          );
          return { enabledTools: newEnabledTools };
        });
        logger.debug(`Tool enabled: ${toolName}`);
      },

      disableTool: (toolName: string) => {
        set(state => {
          const newEnabledTools = new Set(state.enabledTools);
          newEnabledTools.delete(toolName);
          // Save to storage asynchronously
          saveToolEnablementState(newEnabledTools).catch(error =>
            logger.error('[ToolStore] Failed to save tool enablement state:', error),
          );
          return { enabledTools: newEnabledTools };
        });
        logger.debug(`Tool disabled: ${toolName}`);
      },

      enableAllTools: () => {
        set(state => {
          const newEnabledTools = new Set(state.availableTools.map(tool => tool.name));
          // Save to storage asynchronously
          saveToolEnablementState(newEnabledTools).catch(error =>
            logger.error('[ToolStore] Failed to save tool enablement state:', error),
          );
          return { enabledTools: newEnabledTools };
        });
        logger.debug('[ToolStore] All tools enabled');
      },

      disableAllTools: () => {
        const newEnabledTools = new Set<string>();
        set({ enabledTools: newEnabledTools });
        // Save to storage asynchronously
        saveToolEnablementState(newEnabledTools).catch(error =>
          logger.error('[ToolStore] Failed to save tool enablement state:', error),
        );
        logger.debug('[ToolStore] All tools disabled');
      },

      isToolEnabled: (toolName: string): boolean => {
        return get().enabledTools.has(toolName);
      },

      loadToolEnablementState: async () => {
        set({ isLoadingEnablement: true });
        try {
          const [stored, known] = await Promise.all([getToolEnablementState(), getKnownTools()]);
          const current = get().availableTools.map(tool => tool.name);
          if (!current.length) {
            set({ enabledTools: stored, isLoadingEnablement: false });
            return;
          }
          const { enabled, known: nextKnown } = resolveEnablement(stored, known, current);
          set({ enabledTools: enabled, isLoadingEnablement: false });
          if (enabled.size !== stored.size) await saveToolEnablementState(enabled);
          if (!known || nextKnown.size !== known.size) await saveKnownTools(nextKnown);
          logger.debug(`Tool enablement state loaded: ${enabled.size} names enabled`);
        } catch (error) {
          logger.error('[ToolStore] Failed to load tool enablement state:', error);
          set({ isLoadingEnablement: false });
        }
      },
    }),
    { name: 'ToolStore', store: 'tool' },
  ),
);
