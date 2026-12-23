import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('Storage');

/** Null if nothing was saved yet, or it cannot be read. */
const readNames = async (key: string): Promise<Set<string> | null> => {
  try {
    const value = (await chrome.storage.local.get(key))[key];
    return Array.isArray(value) ? new Set(value as string[]) : null;
  } catch (error) {
    logger.debug(`Could not read ${key}:`, error);
    return null;
  }
};

const saveNames = async (key: string, names: Set<string>): Promise<void> => {
  try {
    await chrome.storage.local.set({ [key]: Array.from(names) });
  } catch (error) {
    logger.debug(`Could not save ${key}:`, error);
  }
};

const ENABLED_TOOLS_KEY = 'mcp_tool_enablement';
const KNOWN_TOOLS_KEY = 'mcp_tool_known';

export const getToolEnablementState = async (): Promise<Set<string>> =>
  (await readNames(ENABLED_TOOLS_KEY)) ?? new Set();
export const saveToolEnablementState = (names: Set<string>): Promise<void> => saveNames(ENABLED_TOOLS_KEY, names);

/** Tool names seen before (null until first recorded), so never-seen tools can default to enabled. */
export const getKnownTools = (): Promise<Set<string> | null> => readNames(KNOWN_TOOLS_KEY);
export const saveKnownTools = (names: Set<string>): Promise<void> => saveNames(KNOWN_TOOLS_KEY, names);
