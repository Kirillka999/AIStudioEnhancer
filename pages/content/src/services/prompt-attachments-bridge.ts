/**
 * Content-script client for `chrome-extension/public/prompt-attachments-bridge.js` (MAIN world).
 *
 * Provides a typed async RPC interface + synchronous cached state for reading,
 * detaching, restoring, and discarding Google AI Studio's prompt-box attachments
 * across ALL attachment types (local files/images/video/audio, pasted large text,
 * Google Drive files, YouTube videos, sample media, recorded audio, camera photos,
 * Figma selections, proto messages).
 */

import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('PromptAttachmentsBridge');

const REQ_SOURCE = 'aistudio-enhancer-attachments-req';
const RES_SOURCE = 'aistudio-enhancer-attachments-res';
const EVT_SOURCE = 'aistudio-enhancer-attachments-evt';
const RPC_TIMEOUT_MS = 2000;

export type AttachmentKind = 'IMAGE' | 'VIDEO' | 'YOUTUBE' | 'AUDIO' | 'FILE';

export interface QueuedAttachmentSummary {
  id: string;
  kind: AttachmentKind;
  name: string;
  mimeType?: string;
  thumbnailUrl?: string;
  isPastedText?: boolean;
  status: string;
  isPreparing: boolean;
  hasError: boolean;
  errorMessage?: string;
  tokenCount?: number;
  tokenText?: string;
  duration?: string;
}

export interface PromptAttachmentsState {
  ready: boolean;
  count: number;
  hasPreparing: boolean;
  hasError: boolean;
  items: QueuedAttachmentSummary[];
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const EMPTY_STATE: PromptAttachmentsState = {
  ready: false,
  count: 0,
  hasPreparing: false,
  hasError: false,
  items: [],
};

function readDomFallbackState(): PromptAttachmentsState {
  const cards = Array.from(document.querySelectorAll<HTMLElement>('ms-prompt-box ms-prompt-media'));
  if (cards.length === 0) {
    return { ...EMPTY_STATE };
  }

  let hasPreparing = false;
  let hasError = false;
  const items: QueuedAttachmentSummary[] = cards.map((card, idx) => {
    const name = card.querySelector('.name')?.textContent?.trim() || 'Attachment';
    const imgSrc = card.querySelector<HTMLImageElement>('.preview-container img')?.getAttribute('src') || undefined;
    const tokenText = card.querySelector('[data-test-id="token-count"]')?.textContent?.trim() || undefined;
    const statusEl = card.querySelector('[data-test-id="status"]');
    const errorEl = card.querySelector('.token-status-error, .prompt-media-item-container.has-error');

    let kind: AttachmentKind = 'FILE';
    if (card.querySelector('ms-prompt-image')) kind = 'IMAGE';
    else if (card.querySelector('ms-prompt-video')) kind = 'VIDEO';
    else if (card.querySelector('ms-prompt-audio')) kind = 'AUDIO';

    const itemError = Boolean(errorEl);
    const itemPreparing = Boolean(statusEl && !statusEl.classList.contains('token-status-error'));
    if (itemPreparing) hasPreparing = true;
    if (itemError) hasError = true;

    return {
      id: `dom-${idx}`,
      kind,
      name,
      thumbnailUrl: imgSrc,
      isPastedText: /^Paste\b/i.test(name),
      status: itemError ? 'ERROR' : itemPreparing ? 'PREPARING' : 'READY',
      isPreparing: itemPreparing,
      hasError: itemError,
      tokenText,
    };
  });

  return {
    ready: false,
    count: items.length,
    hasPreparing,
    hasError,
    items,
  };
}

class PromptAttachmentsBridge {
  private static instance: PromptAttachmentsBridge | null = null;

  private isInitialized = false;
  private reqSeq = 0;
  private pending = new Map<string, PendingRequest>();
  private cachedState: PromptAttachmentsState = { ...EMPTY_STATE };
  private listeners = new Set<(state: PromptAttachmentsState) => void>();
  private messageHandler: ((ev: MessageEvent) => void) | null = null;

  static getInstance(): PromptAttachmentsBridge {
    if (!PromptAttachmentsBridge.instance) {
      PromptAttachmentsBridge.instance = new PromptAttachmentsBridge();
    }
    return PromptAttachmentsBridge.instance;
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
          entry.resolve(data.result);
        }
        return;
      }

      if (data.source === EVT_SOURCE && data.type === 'attachments-changed' && data.state) {
        this.updateCachedState(data.state as PromptAttachmentsState);
      }
    };

    window.addEventListener('message', this.messageHandler);
    void this.refreshState();
  }

  public cleanup(): void {
    if (this.messageHandler) {
      window.removeEventListener('message', this.messageHandler);
      this.messageHandler = null;
    }
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('PromptAttachmentsBridge cleaned up'));
    }
    this.pending.clear();
    this.listeners.clear();
    this.cachedState = { ...EMPTY_STATE };
    this.isInitialized = false;
  }

  public subscribe(listener: (state: PromptAttachmentsState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Synchronous read of the current prompt-box attachment state.
   * Uses the MAIN-world signal cache when available, falling back to DOM inspection
   * if the MAIN-world bridge hasn't attached yet.
   */
  public getCachedState(): PromptAttachmentsState {
    if (this.cachedState.ready) {
      return this.cachedState;
    }
    return readDomFallbackState();
  }

  public async refreshState(): Promise<PromptAttachmentsState> {
    this.initialize();
    try {
      const res = await this.request<PromptAttachmentsState>('get-state');
      if (res && typeof res.count === 'number') {
        this.updateCachedState(res);
        return res;
      }
    } catch (err) {
      logger.debug('refreshState failed:', err);
    }
    return this.getCachedState();
  }

  public async detachCurrent(): Promise<{
    ok: boolean;
    stashId: string | null;
    items: QueuedAttachmentSummary[];
  }> {
    this.initialize();
    try {
      const res = await this.request<{
        ok?: boolean;
        stashId?: string | null;
        items?: QueuedAttachmentSummary[];
        error?: string;
      }>('detach-current');

      if (!res || !res.ok) {
        logger.warn('detachCurrent failed:', res?.error || 'unknown error');
        return { ok: false, stashId: null, items: [] };
      }

      if (res.stashId) {
        this.updateCachedState({
          ready: true,
          count: 0,
          hasPreparing: false,
          hasError: false,
          items: [],
        });
      }

      return {
        ok: true,
        stashId: res.stashId ?? null,
        items: Array.isArray(res.items) ? res.items : [],
      };
    } catch (err) {
      logger.warn('detachCurrent RPC error:', err);
      return { ok: false, stashId: null, items: [] };
    }
  }

  public async restoreStash(
    stashId: string,
    opts: { mode?: 'merge' | 'replace'; keepStash?: boolean } = {},
  ): Promise<boolean> {
    this.initialize();
    if (!stashId) return false;
    try {
      const res = await this.request<{ ok?: boolean; error?: string }>('restore-stash', {
        stashId,
        mode: opts.mode ?? 'merge',
        keepStash: Boolean(opts.keepStash),
      });
      if (!res || !res.ok) {
        logger.warn('restoreStash failed:', res?.error || 'unknown error');
        return false;
      }
      await this.refreshState();
      return true;
    } catch (err) {
      logger.warn('restoreStash RPC error:', err);
      return false;
    }
  }

  public async discardStash(stashId: string): Promise<void> {
    if (!stashId) return;
    this.initialize();
    try {
      await this.request('discard-stash', { stashId });
    } catch (err) {
      logger.debug('discardStash error:', err);
    }
  }

  public async clearAllStashes(): Promise<void> {
    this.initialize();
    try {
      await this.request('clear-all-stashes');
    } catch (err) {
      logger.debug('clearAllStashes error:', err);
    }
  }

  public async clearCurrent(): Promise<boolean> {
    this.initialize();
    try {
      const res = await this.request<{ ok?: boolean }>('clear-current');
      if (res?.ok) {
        this.updateCachedState({
          ready: true,
          count: 0,
          hasPreparing: false,
          hasError: false,
          items: [],
        });
        return true;
      }
      return false;
    } catch (err) {
      logger.debug('clearCurrent error:', err);
      return false;
    }
  }

  public async attachTextFile(opts: { name: string; content: string; mimeType?: string }): Promise<boolean> {
    this.initialize();
    try {
      const res = await this.request<{ ok?: boolean; method?: string; error?: string }>('attach-text-file', {
        name: opts.name,
        content: opts.content,
        mimeType: opts.mimeType ?? 'text/plain',
      });
      if (!res?.ok) {
        logger.warn('attachTextFile failed:', res?.error || 'unknown error');
        return false;
      }
      logger.debug(`Attached text file via ${res.method || 'bridge'}: ${opts.name}`);
      return true;
    } catch (err) {
      logger.warn('attachTextFile RPC error:', err);
      return false;
    }
  }

  private updateCachedState(next: PromptAttachmentsState): void {
    this.cachedState = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch (err) {
        logger.debug('Attachment state listener error:', err);
      }
    }
  }

  private request<T = any>(action: string, params?: Record<string, unknown>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const reqId = `att-req-${Date.now()}-${++this.reqSeq}`;
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`PromptAttachmentsBridge request '${action}' timed out`));
      }, RPC_TIMEOUT_MS);

      this.pending.set(reqId, { resolve, reject, timer });

      window.postMessage(
        {
          source: REQ_SOURCE,
          reqId,
          action,
          params: params || {},
        },
        window.location.origin,
      );
    });
  }
}

export const promptAttachmentsBridge = PromptAttachmentsBridge.getInstance();
