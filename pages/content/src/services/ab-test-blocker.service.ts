/**
 * Content-script controller for `chrome-extension/public/ab-test-blocker.js` (MAIN world).
 *
 * Syncs `useUIStore.blockAbTestsEnabled` to the MAIN-world Inline Preference Vote blocker
 * so toggling `Block A/B tests` in Run settings takes effect immediately without reloading.
 */

import { createLogger } from '@extension/shared/lib/logger';
import { useUIStore } from '../stores/ui.store';

const logger = createLogger('AbTestBlockerService');

const REQ_SOURCE = 'aistudio-enhancer-ab-blocker-req';
const RES_SOURCE = 'aistudio-enhancer-ab-blocker-res';
const EVT_SOURCE = 'aistudio-enhancer-ab-blocker-evt';
const RPC_TIMEOUT_MS = 1500;

export interface AbTestBlockerStatus {
  hooked: boolean;
  enabled: boolean;
  interceptedCalls: number;
  /** Status of `angular-di-hooks.js` (null if it did not load): which matchers wrapped/found services. */
  angularHooks?: unknown;
}

class AbTestBlockerService {
  private static instance: AbTestBlockerService | null = null;

  private isInitialized = false;
  private reqSeq = 0;
  private pending = new Map<
    string,
    { resolve: (val: AbTestBlockerStatus) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private messageHandler: ((ev: MessageEvent) => void) | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private lastStatus: AbTestBlockerStatus = {
    hooked: false,
    enabled: true,
    interceptedCalls: 0,
  };

  static getInstance(): AbTestBlockerService {
    if (!AbTestBlockerService.instance) {
      AbTestBlockerService.instance = new AbTestBlockerService();
    }
    return AbTestBlockerService.instance;
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    this.messageHandler = (ev: MessageEvent) => {
      if (ev.source !== window) return;
      const data = ev.data;
      if (!data || typeof data !== 'object') return;

      if (data.source === RES_SOURCE && typeof data.reqId === 'string') {
        const entry = this.pending.get(data.reqId);
        if (entry) {
          this.pending.delete(data.reqId);
          clearTimeout(entry.timer);
          if (data.result) {
            this.lastStatus = data.result as AbTestBlockerStatus;
          }
          entry.resolve(this.lastStatus);
        }
        return;
      }

      if (data.source === EVT_SOURCE && data.type === 'status' && data.status) {
        this.lastStatus = data.status as AbTestBlockerStatus;
      }
    };

    window.addEventListener('message', this.messageHandler);

    // Push initial persisted state immediately
    const initialEnabled = useUIStore.getState().blockAbTestsEnabled;
    this.lastStatus.enabled = initialEnabled;
    void this.syncEnabled(initialEnabled);

    this.unsubscribeStore = useUIStore.subscribe((state, prevState) => {
      if (state.blockAbTestsEnabled !== prevState.blockAbTestsEnabled) {
        void this.syncEnabled(state.blockAbTestsEnabled);
      }
    });

    logger.debug(`AbTestBlockerService initialized (enabled=${initialEnabled})`);
  }

  public cleanup(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    if (this.messageHandler) {
      window.removeEventListener('message', this.messageHandler);
      this.messageHandler = null;
    }
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
    }
    this.pending.clear();
    this.isInitialized = false;
  }

  public getCachedStatus(): AbTestBlockerStatus {
    return { ...this.lastStatus };
  }

  public getLastStatus(): AbTestBlockerStatus {
    return this.lastStatus;
  }

  public async refreshStatus(): Promise<AbTestBlockerStatus> {
    return this.request('get-status');
  }

  private async syncEnabled(enabled: boolean): Promise<void> {
    this.lastStatus.enabled = enabled;
    await this.request('set-enabled', { enabled });
  }

  private request(action: string, extra?: Record<string, unknown>): Promise<AbTestBlockerStatus> {
    return new Promise(resolve => {
      const reqId = `ab-req-${Date.now()}-${++this.reqSeq}`;
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        resolve(this.getCachedStatus());
      }, RPC_TIMEOUT_MS);

      this.pending.set(reqId, { resolve, timer });

      window.postMessage(
        {
          source: REQ_SOURCE,
          reqId,
          action,
          ...(extra || {}),
        },
        window.location.origin,
      );
    });
  }
}

export const abTestBlockerService = AbTestBlockerService.getInstance();
