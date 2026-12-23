import { create } from 'zustand';
import { getKnownTools, getToolEnablementState, saveKnownTools, saveToolEnablementState } from '../utils/storage';
import { resolveEnablement } from './toolEnablement';
import type { Tool } from '../types/stores';
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('useToolStore');

interface ToolState {
  availableTools: Tool[];
  enabledTools: Set<string>; // names of enabled tools

  setAvailableTools: (tools: Tool[]) => void;
  enableTool: (toolName: string) => void;
  disableTool: (toolName: string) => void;
  enableAllTools: () => void;
  disableAllTools: () => void;
  isToolEnabled: (toolName: string) => boolean;
  loadToolEnablementState: () => Promise<void>;
}

export const useToolStore = create<ToolState>()((set, get) => {
  const setEnabledTools = (names: Iterable<string>) => {
    const enabledTools = new Set(names);
    set({ enabledTools });
    void saveToolEnablementState(enabledTools);
  };

  return {
    availableTools: [],
    enabledTools: new Set(),

    setAvailableTools: tools => {
      set({ availableTools: tools });
      logger.debug('Available tools updated:', tools);
      void get().loadToolEnablementState();
    },

    enableTool: toolName => setEnabledTools([...get().enabledTools, toolName]),
    disableTool: toolName => setEnabledTools([...get().enabledTools].filter(name => name !== toolName)),
    enableAllTools: () => setEnabledTools(get().availableTools.map(tool => tool.name)),
    disableAllTools: () => setEnabledTools([]),
    isToolEnabled: toolName => get().enabledTools.has(toolName),

    loadToolEnablementState: async () => {
      const [stored, known] = await Promise.all([getToolEnablementState(), getKnownTools()]);
      const current = get().availableTools.map(tool => tool.name);
      if (!current.length) {
        set({ enabledTools: stored });
        return;
      }
      const { enabled, known: nextKnown } = resolveEnablement(stored, known, current);
      set({ enabledTools: enabled });
      if (enabled.size !== stored.size) await saveToolEnablementState(enabled);
      if (!known || nextKnown.size !== known.size) await saveKnownTools(nextKnown);
      logger.debug(`Tool enablement state loaded: ${enabled.size} names enabled`);
    },
  };
});
