// hooks/useStores.ts
import { useAppStore } from '../stores/app.store';
import { useConnectionStore } from '../stores/connection.store';
import { useToolStore } from '../stores/tool.store';
import type { AppState } from '../stores/app.store';
import { useUIStore } from '../stores/ui.store';
import { useShallow } from 'zustand/shallow';

// Composed store hook for components that need multiple stores
export const useStores = () => {
  const app = useAppStore();
  const connection = useConnectionStore();
  const tools = useToolStore();
  const ui = useUIStore();

  return {
    app,
    connection,
    tools,
    ui,
  };
};

// Granular hooks for specific store slices with shallow comparison
// App Store hooks
export const useAppInitialization = () =>
  useAppStore(
    useShallow((state: AppState) => ({
      isInitialized: state.isInitialized,
      initialize: state.initialize,
      initializationError: state.initializationError,
    })),
  );

export const useGlobalSettings = () =>
  useAppStore(
    useShallow(state => ({
      settings: state.globalSettings,
      updateSettings: state.updateSettings,
    })),
  );

export const useCurrentSite = () =>
  useAppStore(
    useShallow(state => ({
      site: state.currentSite,
      host: state.currentHost,
      setSite: state.setCurrentSite,
    })),
  );

export const useConnectionStatus = () =>
  useConnectionStore(
    useShallow(state => ({
      status: state.status,
      isConnected: state.status === 'connected',
      isConnecting: state.status === 'connecting',
      isReconnecting: state.isReconnecting,
      error: state.error,
      serverConfig: state.serverConfig,
      lastConnectedAt: state.lastConnectedAt,
      connectionAttempts: state.connectionAttempts,
      maxRetryAttempts: state.serverConfig.retryAttempts,
    })),
  );

export const useServerConfig = () =>
  useConnectionStore(
    useShallow(state => ({
      config: state.serverConfig,
      setConfig: state.setServerConfig,
    })),
  );

export const useAvailableTools = () =>
  useToolStore(
    useShallow(state => ({
      tools: state.availableTools,
      setAvailableTools: state.setAvailableTools,
    })),
  );

export const useDetectedTools = () =>
  useToolStore(
    useShallow(state => ({
      tools: state.detectedTools,
      addTool: state.addDetectedTool,
      clearTools: state.clearDetectedTools,
    })),
  );

export const useToolExecution = () =>
  useToolStore(
    useShallow(state => ({
      executions: state.toolExecutions,
      isExecuting: state.isExecuting,
      lastExecutionId: state.lastExecutionId,
      startExecution: state.startToolExecution,
      updateExecution: state.updateToolExecution,
      completeExecution: state.completeToolExecution,
      getExecution: state.getToolExecution,
    })),
  );

export const useToolEnablement = () =>
  useToolStore(
    useShallow(state => ({
      enabledTools: state.enabledTools,
      isLoadingEnablement: state.isLoadingEnablement,
      enableTool: state.enableTool,
      disableTool: state.disableTool,
      enableAllTools: state.enableAllTools,
      disableAllTools: state.disableAllTools,
      isToolEnabled: state.isToolEnabled,
      loadToolEnablementState: state.loadToolEnablementState,
    })),
  );

// Additional Tool Store hooks
export const useToolActions = () =>
  useToolStore(
    useShallow(state => ({
      getExecution: state.getToolExecution,
    })),
  );

// UI Store hooks
export const useSidebar = () =>
  useUIStore(
    useShallow(state => ({
      isVisible: state.sidebar.isVisible,
      width: state.sidebar.width,
      isMinimized: state.sidebar.isMinimized,
      position: state.sidebar.position,
      toggle: state.toggleSidebar,
      toggleMinimize: state.toggleMinimize,
      resize: state.resizeSidebar,
      setVisibility: state.setSidebarVisibility,
    })),
  );

export const useTheme = () =>
  useUIStore(
    useShallow(state => ({
      theme: state.theme,
      setTheme: state.setTheme,
    })),
  );

export const useNotifications = () =>
  useUIStore(
    useShallow(state => ({
      notifications: state.notifications,
      addNotification: state.addNotification,
      removeNotification: state.removeNotification,
      clearNotifications: state.clearNotifications,
    })),
  );

export const usePreferences = () =>
  useUIStore(
    useShallow(state => ({
      preferences: state.preferences,
      updatePreferences: state.updatePreferences,
    })),
  );

export const useUILoading = () =>
  useUIStore(
    useShallow(state => ({
      isLoading: state.isLoading,
      setLoading: state.setGlobalLoading,
    })),
  );

export const useUIError = () =>
  useUIStore(
    useShallow(state => ({
      activeModal: state.activeModal,
      openModal: state.openModal,
      closeModal: state.closeModal,
    })),
  );

// Additional UI Store hooks - using more descriptive names
export const useSidebarState = () =>
  useUIStore(
    useShallow(state => ({
      isVisible: state.sidebar.isVisible,
      isMinimized: state.sidebar.isMinimized,
      position: state.sidebar.position,
      width: state.sidebar.width,
      toggleSidebar: state.toggleSidebar,
      toggleMinimize: state.toggleMinimize,
      resizeSidebar: state.resizeSidebar,
      setSidebarVisibility: state.setSidebarVisibility,
    })),
  );

export const useUserPreferences = () =>
  useUIStore(
    useShallow(state => ({
      preferences: state.preferences,
      updatePreferences: state.updatePreferences,
    })),
  );

// Hook for MCP toggle state management
export const useMCPState = () =>
  useUIStore(
    useShallow(state => ({
      mcpEnabled: state.mcpEnabled,
      setMCPEnabled: state.setMCPEnabled,
    })),
  );

export const useModal = () =>
  useUIStore(
    useShallow(state => ({
      activeModal: state.activeModal,
      openModal: state.openModal,
      closeModal: state.closeModal,
    })),
  );

// Performance-optimized hooks for specific use cases
export const useConnectionHealth = () =>
  useConnectionStore(
    useShallow(state => ({
      lastConnectedAt: state.lastConnectedAt,
    })),
  );

export const useAppError = () =>
  useAppStore(
    useShallow(state => ({
      error: state.initializationError,
      resetState: state.resetState,
    })),
  );

// Utility hook for getting all store states (use sparingly)
export const useAllStoreStates = () => ({
  app: useAppStore.getState(),
  connection: useConnectionStore.getState(),
  tools: useToolStore.getState(),
  ui: useUIStore.getState(),
});
