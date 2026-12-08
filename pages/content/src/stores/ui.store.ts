import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { devtools } from 'zustand/middleware'; // persist is now imported with createJSONStorage
import { eventBus } from '../events';
import type { UserPreferences, SidebarState, Notification, GlobalSettings } from '../types/stores';
import type { RemoteNotification, NotificationAction } from './config.store';
import { useAppStore, type AppState } from './app.store'; // Assuming AppState includes theme
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('useUIStore');

export interface UIState {
  sidebar: SidebarState;
  preferences: UserPreferences;
  notifications: Notification[];
  activeModal: string | null; // e.g., 'settingsModal', 'confirmActionModal'
  isLoading: boolean; // Global UI loading state
  theme: GlobalSettings['theme']; // Centralized theme management
  mcpEnabled: boolean; // Separate MCP toggle state that persists across page refreshes
  messageQueuesEnabled: boolean; // Toggle for message queueing while generating or running tools
  blockAbTestsEnabled: boolean; // Prevent AI Studio from opting GenerateContent requests into inline A/B voting
  /** How long tool calls wait for an unreachable MCP server before Gemini is told they failed. */
  mcpUnreachableTimeoutSec: number;
  /** Max run time of one MCP tool call before it fails with a timeout. */
  toolCallTimeoutSec: number;
  quoteSelectionEnabled: boolean; // Show floating Quote button when selecting text in chat turns
  customSttEnabled: boolean; // Replace AI Studio mic button with custom WebSocket STT
  customSttServerUrl: string; // Base URL or WS URL of custom STT server
  customSttApiKey: string; // API key sent as api_key query param

  // Actions
  toggleSidebar: (reason?: string) => void;
  toggleMinimize: (reason?: string) => void;
  resizeSidebar: (width: number) => void;
  setSidebarVisibility: (visible: boolean, reason?: string) => void;
  updatePreferences: (prefs: Partial<UserPreferences>) => void;
  addNotification: (notification: Omit<Notification, 'id' | 'timestamp'>) => string; // Returns notification ID
  addRemoteNotification: (notification: RemoteNotification) => string; // Enhanced remote notification support
  removeNotification: (id: string) => void;
  dismissNotification: (id: string, reason?: string) => void;
  clearNotifications: () => void;
  openModal: (modalName: string) => void;
  closeModal: () => void;
  setGlobalLoading: (loading: boolean) => void;
  setTheme: (theme: GlobalSettings['theme']) => void;
  setMCPEnabled: (enabled: boolean, reason?: string) => void; // Action to control MCP state
  setMessageQueuesEnabled: (enabled: boolean) => void;
  setBlockAbTestsEnabled: (enabled: boolean) => void;
  setMcpUnreachableTimeoutSec: (seconds: number) => void;
  setToolCallTimeoutSec: (seconds: number) => void;
  setQuoteSelectionEnabled: (enabled: boolean) => void;
  setCustomSttEnabled: (enabled: boolean) => void;
  setCustomSttConfig: (config: { serverUrl?: string; apiKey?: string }) => void;
}

const initialSidebarState: SidebarState = {
  isVisible: true, // Default to visible for first-time users; persisted value will override for returning users
  isMinimized: false,
  position: 'left',
  width: 320, // Default width from app.store, could be synced or independent
};

export const initialUserPreferences: UserPreferences = {
  autoSubmit: false,
  autoInsert: false, // New automation field
  autoExecute: false, // New automation field
  notifications: true,
  theme: 'system', // Default theme
  language: navigator.language || 'en-US',
  isPushMode: false,
  sidebarWidth: 320,
  isMinimized: false,
  customInstructions: '',
  customInstructionsEnabled: false,
  promptMode: 'compact', // Default to the token-efficient compact generator
  autoInsertDelay: 2, // Default delay in seconds
  autoExecuteDelay: 2, // Default delay in seconds
  autoSubmitDelay: 2, // Default delay in seconds
};

const initialState: Omit<
  UIState,
  | 'toggleSidebar'
  | 'toggleMinimize'
  | 'resizeSidebar'
  | 'setSidebarVisibility'
  | 'updatePreferences'
  | 'addNotification'
  | 'addRemoteNotification'
  | 'removeNotification'
  | 'dismissNotification'
  | 'clearNotifications'
  | 'openModal'
  | 'closeModal'
  | 'setGlobalLoading'
  | 'setTheme'
  | 'setMCPEnabled'
  | 'setMessageQueuesEnabled'
  | 'setBlockAbTestsEnabled'
  | 'setMcpUnreachableTimeoutSec'
  | 'setToolCallTimeoutSec'
  | 'setQuoteSelectionEnabled'
  | 'setCustomSttEnabled'
  | 'setCustomSttConfig'
> = {
  sidebar: initialSidebarState,
  preferences: initialUserPreferences,
  notifications: [],
  activeModal: null,
  isLoading: false,
  theme: initialUserPreferences.theme,
  mcpEnabled: true, // Default to enabled - user must explicitly disable MCP
  messageQueuesEnabled: true, // Default to enabled - user can toggle off in Run settings
  blockAbTestsEnabled: true, // Default to enabled - prevent random inline A/B preference tests
  mcpUnreachableTimeoutSec: 60,
  toolCallTimeoutSec: 30,
  quoteSelectionEnabled: true, // Default to enabled - show floating Quote button on chat text selection
  customSttEnabled: false,
  customSttServerUrl: '',
  customSttApiKey: '',
};

export const useUIStore = create<UIState>()(
  devtools(
    persist(
      (set, get) => ({
        ...initialState,

        toggleSidebar: (reason?: string) => {
          const newVisibility = !get().sidebar.isVisible;
          set(state => ({ sidebar: { ...state.sidebar, isVisible: newVisibility } }));
          logger.debug(
            `Sidebar toggled to ${newVisibility ? 'visible' : 'hidden'}. Reason: ${reason || 'user action'}`,
          );
          eventBus.emit('ui:sidebar-toggle', { visible: newVisibility, reason: reason || 'user action' });
        },

        toggleMinimize: (reason?: string) => {
          const newMinimized = !get().sidebar.isMinimized;
          set(state => ({
            sidebar: { ...state.sidebar, isMinimized: newMinimized },
            preferences: { ...state.preferences, isMinimized: newMinimized },
          }));
          logger.debug(`Sidebar ${newMinimized ? 'minimized' : 'expanded'}. Reason: ${reason || 'user action'}`);
          eventBus.emit('ui:sidebar-minimize', { minimized: newMinimized, reason: reason || 'user action' });
        },

        resizeSidebar: (width: number) => {
          set(state => ({ sidebar: { ...state.sidebar, width } }));
          logger.debug(`Sidebar resized to: ${width}px`);
          eventBus.emit('ui:sidebar-resize', { width });
        },

        setSidebarVisibility: (visible: boolean, reason?: string) => {
          set(state => ({ sidebar: { ...state.sidebar, isVisible: visible } }));
          logger.debug(`Sidebar visibility set to ${visible}. Reason: ${reason || 'programmatic'}`);
          eventBus.emit('ui:sidebar-toggle', { visible, reason: reason || 'programmatic' });
        },

        updatePreferences: (prefs: Partial<UserPreferences>) => {
          const oldPrefs = get().preferences;
          const newPrefs = { ...oldPrefs, ...prefs };
          set({ preferences: newPrefs });
          logger.debug('[UIStore] Preferences updated:', newPrefs);
          eventBus.emit('ui:preferences-updated', { preferences: newPrefs });
          // If theme is part of preferences and changes, also update the global theme
          if (prefs.theme && prefs.theme !== oldPrefs.theme) {
            get().setTheme(prefs.theme);
          }
        },

        addNotification: (notificationData: Omit<Notification, 'id' | 'timestamp'>): string => {
          const newNotification: Notification = {
            ...notificationData,
            id: `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            timestamp: Date.now(),
          };
          set(state => ({ notifications: [...state.notifications, newNotification] }));
          logger.debug('[UIStore] Notification added:', newNotification);
          eventBus.emit('ui:notification-added', { notification: newNotification });
          return newNotification.id;
        },

        addRemoteNotification: (notification: RemoteNotification): string => {
          // Import config store to check notification limits
          const { useConfigStore } = require('./config.store');
          const configStore = useConfigStore.getState();

          // Check if notifications are enabled
          if (!configStore.notificationConfig.enabled) {
            logger.debug('[UIStore] Remote notifications disabled, ignoring:', notification.id);
            return '';
          }

          // Check frequency limits
          const today = new Date().toDateString();
          const todayNotifications = get().notifications.filter(
            n => new Date(n.timestamp).toDateString() === today && (n as any).source === 'remote',
          ).length;

          if (todayNotifications >= configStore.notificationConfig.maxPerDay) {
            logger.debug('[UIStore] Daily notification limit reached, ignoring:', notification.id);
            eventBus.emit('notification:frequency-limited', {
              notificationId: notification.id,
              reason: 'Daily limit exceeded',
            });
            return '';
          }

          // Create enhanced notification
          const newNotification: Notification & {
            source: 'remote';
            campaignId?: string;
            actions?: NotificationAction[];
            priority?: number;
          } = {
            id: notification.id || `remote_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            type: notification.type,
            title: notification.title,
            message: notification.message,
            duration: notification.duration,
            timestamp: Date.now(),
            source: 'remote',
            campaignId: notification.campaignId,
            actions: notification.actions,
            priority: notification.priority || 1,
          };

          // Add to notifications list, sorting by priority
          set(state => ({
            notifications: [...state.notifications, newNotification].sort(
              (a, b) => ((b as any).priority || 1) - ((a as any).priority || 1),
            ),
          }));

          // Mark as shown in config store
          configStore.markNotificationShown(newNotification.id);
          configStore.addNotificationToHistory(newNotification.id);

          // Emit events
          eventBus.emit('ui:notification-added', { notification: newNotification });
          eventBus.emit('notification:shown', {
            notificationId: newNotification.id,
            source: 'remote',
            timestamp: Date.now(),
          });

          logger.debug('[UIStore] Remote notification added:', newNotification);
          return newNotification.id;
        },

        removeNotification: (id: string) => {
          set(state => ({ notifications: state.notifications.filter(n => n.id !== id) }));
          logger.debug(`Notification removed: ${id}`);
          eventBus.emit('ui:notification-removed', { id });
        },

        dismissNotification: (id: string, reason?: string) => {
          const notification = get().notifications.find(n => n.id === id);
          if (notification) {
            // Track dismissal for remote notifications
            if ((notification as any).source === 'remote') {
              eventBus.emit('notification:dismissed', {
                notificationId: id,
                reason: reason || 'user_dismissed',
                timestamp: Date.now(),
              });
            }
          }

          // Remove the notification
          get().removeNotification(id);
        },

        clearNotifications: () => {
          get().notifications.forEach(n => eventBus.emit('ui:notification-removed', { id: n.id }));
          set({ notifications: [] });
          logger.debug('[UIStore] All notifications cleared.');
        },

        openModal: (modalName: string) => {
          set({ activeModal: modalName });
          logger.debug(`Modal opened: ${modalName}`);
        },

        closeModal: () => {
          logger.debug(`Modal closed: ${get().activeModal}`);
          set({ activeModal: null });
        },

        setGlobalLoading: (loading: boolean) => {
          set({ isLoading: loading });
          logger.debug(`Global loading state: ${loading}`);
        },

        setTheme: (theme: GlobalSettings['theme']) => {
          set({ theme });
          logger.debug(`Theme changed to: ${theme}`);
          eventBus.emit('ui:theme-changed', { theme });
          // Also update preferences if they should be kept in sync
          if (get().preferences.theme !== theme) {
            set(state => ({ preferences: { ...state.preferences, theme } }));
            eventBus.emit('ui:preferences-updated', { preferences: get().preferences });
          }
        },

        setMCPEnabled: (enabled: boolean, reason?: string) => {
          const previousState = get().mcpEnabled;
          set({ mcpEnabled: enabled });

          logger.debug(`MCP toggle set to ${enabled}. Reason: ${reason || 'user action'}`);

          // Emit event for components that need to react to MCP state changes
          eventBus.emit('ui:mcp-toggle', { enabled, reason: reason || 'user action', previousState });
        },

        setMessageQueuesEnabled: (enabled: boolean) => {
          set({ messageQueuesEnabled: enabled });
          logger.debug(`Message queues toggle set to ${enabled}`);
        },

        setBlockAbTestsEnabled: (enabled: boolean) => {
          set({ blockAbTestsEnabled: enabled });
          logger.debug(`Block A/B tests toggle set to ${enabled}`);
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
        name: 'aistudio-enhancer-ui-store',
        storage: createJSONStorage(() => localStorage),
        partialize: state => ({
          // Persist sidebar state and user preferences
          sidebar: {
            width: state.sidebar.width,
            position: state.sidebar.position,
            isVisible: state.sidebar.isVisible,
            isMinimized: state.sidebar.isMinimized,
          },
          preferences: state.preferences,
          theme: state.theme, // Persist theme
          mcpEnabled: state.mcpEnabled, // Persist MCP toggle state across page refreshes
          messageQueuesEnabled: state.messageQueuesEnabled,
          blockAbTestsEnabled: state.blockAbTestsEnabled,
          mcpUnreachableTimeoutSec: state.mcpUnreachableTimeoutSec,
          toolCallTimeoutSec: state.toolCallTimeoutSec,
          quoteSelectionEnabled: state.quoteSelectionEnabled,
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

// Sync theme from app.store's globalSettings if it changes there
// This creates a two-way sync if app.store also updates its globalSettings.theme from ui.store.preferences.theme
// Ensure this logic is robust or handled by a single source of truth for theme.
useAppStore.subscribe((state: AppState, prevState: AppState) => {
  const newTheme = state.globalSettings.theme;
  const oldTheme = prevState.globalSettings.theme;
  if (newTheme && newTheme !== oldTheme) {
    // Check against current UIStore theme to prevent loops and unnecessary updates
    if (newTheme !== useUIStore.getState().theme) {
      logger.debug('[UIStore] Theme changed in AppStore, syncing to UIStore:', newTheme);
      useUIStore.getState().setTheme(newTheme); // Use the existing setTheme action
      // The setTheme action itself emits 'ui:theme-changed', so no need to emit here again.
    }
  }
  if (state.globalSettings.sidebarWidth !== prevState.globalSettings.sidebarWidth) {
    if (useUIStore.getState().sidebar.width !== state.globalSettings.sidebarWidth) {
      logger.debug('[UIStore] Syncing sidebar width from AppStore globalSettings:', state.globalSettings.sidebarWidth);
      useUIStore.getState().resizeSidebar(state.globalSettings.sidebarWidth);
    }
  }
});

// Consider calling unSubAppStore on cleanup if the content script can be unloaded/reloaded.
