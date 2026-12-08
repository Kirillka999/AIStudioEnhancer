// hooks/index.ts

// Store hooks
export {
  useStores,
  useAppInitialization,
  useGlobalSettings,
  useCurrentSite,
  useConnectionStatus,
  useServerConfig,
  useAvailableTools,
  useDetectedTools,
  useToolExecution,
  useToolEnablement,
  useToolActions,
  useSidebar,
  useSidebarState,
  useUserPreferences,
  useMCPState,
  useTheme,
  useNotifications,
  usePreferences,
  useModal,
  useConnectionHealth,
  useAppError,
  useUILoading,
  useUIError,
  useAllStoreStates,
} from './useStores';

// Event hooks
export {
  useEventListener,
  useEventEmitter,
  useEventOnce,
  useEventSync,
  useConditionalEventListener,
  useMultipleEventListeners,
} from './useEventBus';

// Utility hooks (re-export existing ones)
export { useShadowDomStyles } from './useShadowDomStyles';

// TODO: Add these hooks when implemented
// export { usePerformanceMonitor } from './usePerformance';
// export { useErrorHandler } from './useErrorHandler';
