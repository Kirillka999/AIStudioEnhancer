import { logMessage } from './helpers';
const TOOL_ENABLEMENT_KEY = 'mcp_tool_enablement';

/**
 * Get tool enablement state from chrome.storage.local
 * Returns a Set of enabled tool names
 */
export const getToolEnablementState = async (): Promise<Set<string>> => {
  try {
    if (!chrome.storage || !chrome.storage.local) {
      logMessage('[Storage] Chrome storage API not available');
      return new Set();
    }

    const result = await chrome.storage.local.get(TOOL_ENABLEMENT_KEY);
    const enabledToolsArray =
      result && typeof result === 'object' ? (result[TOOL_ENABLEMENT_KEY] as string[]) : undefined;

    if (!enabledToolsArray || !Array.isArray(enabledToolsArray)) {
      logMessage('[Storage] No stored tool enablement state found, returning empty set');
      return new Set();
    }

    logMessage(`[Storage] Retrieved tool enablement state: ${enabledToolsArray.length} enabled tools`);
    return new Set(enabledToolsArray);
  } catch (error) {
    logMessage(
      `[Storage] Error retrieving tool enablement state: ${error instanceof Error ? error.message : String(error)}`,
    );
    return new Set();
  }
};

/**
 * Save tool enablement state to chrome.storage.local
 * Takes a Set of enabled tool names and persists it
 */
export const saveToolEnablementState = async (enabledTools: Set<string>): Promise<void> => {
  try {
    if (!chrome.storage || !chrome.storage.local) {
      logMessage('[Storage] Chrome storage API not available');
      return;
    }

    const enabledToolsArray = Array.from(enabledTools);
    await chrome.storage.local.set({ [TOOL_ENABLEMENT_KEY]: enabledToolsArray });
    logMessage(`[Storage] Saved tool enablement state: ${enabledToolsArray.length} enabled tools`);
  } catch (error) {
    logMessage(
      `[Storage] Error saving tool enablement state: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const KNOWN_TOOLS_KEY = 'mcp_tool_known';

/** Tool names seen before (null until first recorded), so never-seen tools can default to enabled. */
export const getKnownTools = async (): Promise<Set<string> | null> => {
  try {
    const value = (await chrome.storage.local.get(KNOWN_TOOLS_KEY))?.[KNOWN_TOOLS_KEY];
    return Array.isArray(value) ? new Set(value as string[]) : null;
  } catch {
    return null;
  }
};

export const saveKnownTools = async (known: Set<string>): Promise<void> => {
  try {
    await chrome.storage.local.set({ [KNOWN_TOOLS_KEY]: Array.from(known) });
  } catch (error) {
    logMessage(`[Storage] Error saving known tools: ${error instanceof Error ? error.message : String(error)}`);
  }
};
