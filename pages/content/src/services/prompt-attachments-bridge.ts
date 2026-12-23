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
import { AISTUDIO, getPromptMediaCards, readPromptMediaCard, type PromptMediaCardInfo } from '../aistudio/dom';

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

const DEFAULT_NAMES: Record<AttachmentKind, string> = {
  IMAGE: 'Image',
  VIDEO: 'Video',
  YOUTUBE: 'YouTube Video',
  AUDIO: 'Audio',
  FILE: 'Attachment',
};
const PASTED_TEXT_NAME = /^Paste\b/i;

const readCards = (): PromptMediaCardInfo[] => getPromptMediaCards().map(readPromptMediaCard);

/** Completes the attachments from AI Studio's Angular state with what only their cards in the prompt box show. */
export function addCardDetails(
  items: QueuedAttachmentSummary[],
  cards: PromptMediaCardInfo[],
): QueuedAttachmentSummary[] {
  return items.map((item, i) => {
    const card = cards.length === items.length ? cards[i] : undefined;
    const kind = item.kind === 'FILE' && card ? card.kind : item.kind;
    const name = card?.name || item.name || DEFAULT_NAMES[kind];
    return {
      ...item,
      kind,
      name,
      thumbnailUrl: card?.thumbnailUrl || item.thumbnailUrl,
      tokenText: card?.tokenText,
      isPastedText: item.isPastedText || (Boolean(item.mimeType?.startsWith('text/')) && PASTED_TEXT_NAME.test(name)),
      // A video is counted in its card after the state already calls it ready.
      isPreparing: item.isPreparing || (kind === 'VIDEO' && Boolean(card?.preparing)),
      hasError: item.hasError || Boolean(card?.error),
    };
  });
}

function withCardDetails(state: PromptAttachmentsState): PromptAttachmentsState {
  const items = addCardDetails(state.items, readCards());
  return {
    ...state,
    items,
    hasPreparing: items.some(item => item.isPreparing),
    hasError: items.some(item => item.hasError),
  };
}

function readDomFallbackState(): PromptAttachmentsState {
  const cards = readCards();
  if (cards.length === 0) {
    return { ...EMPTY_STATE };
  }

  let hasPreparing = false;
  let hasError = false;
  const items: QueuedAttachmentSummary[] = cards.map((card, idx) => {
    const { thumbnailUrl: imgSrc, tokenText, kind, preparing: itemPreparing, error: itemError } = card;
    const name = card.name || DEFAULT_NAMES[kind];
    if (itemPreparing) hasPreparing = true;
    if (itemError) hasError = true;

    return {
      id: `dom-${idx}`,
      kind,
      name,
      thumbnailUrl: imgSrc,
      isPastedText: PASTED_TEXT_NAME.test(name),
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

  static getInstance(): PromptAttachmentsBridge {
    if (!PromptAttachmentsBridge.instance) {
      PromptAttachmentsBridge.instance = new PromptAttachmentsBridge();
    }
    return PromptAttachmentsBridge.instance;
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    window.addEventListener('message', (ev: MessageEvent) => {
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
        this.updateCachedState(withCardDetails(data.state as PromptAttachmentsState));
      }
    });
    void this.refreshState();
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
        const state = withCardDetails(res);
        this.updateCachedState(state);
        return state;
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
    const cards = readCards(); // detaching removes them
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
        items: Array.isArray(res.items) ? addCardDetails(res.items, cards) : [],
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
        pasteTargetSelector: AISTUDIO.promptBoxContainer.sel,
        fileInputSelector: AISTUDIO.promptFileInput.sel,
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
