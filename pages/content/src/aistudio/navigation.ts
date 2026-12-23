/**
 * Single source of truth for "did the user switch to a different chat?".
 *
 * A few seconds into a brand-new chat AI Studio autosaves it to Drive and rewrites the URL from
 * `/prompts/new_chat` to `/prompts/<id>` in place, without unmounting the chat turns. That must NOT be
 * treated as navigation (it would cancel in-flight tool turns and wipe queued messages). We tell the two
 * apart by keeping a reference to a mounted `<ms-chat-turn>` (the anchor): if it is still connected a
 * moment after the URL change, it is the same chat.
 *
 * Consumers subscribe with `onChatChange` / `onAutosave`. Consumers that must react before doing their
 * own per-tick work (the turn orchestrator) call `check()` synchronously first.
 */
import { createLogger } from '@extension/shared/lib/logger';
import { getFirstChatTurn } from './dom';
import { isNewChatToSavedPromptTransition, isSamePathname } from '../utils/aistudio-url';

const logger = createLogger('ChatNavigation');

const POLL_MS = 250;
/** How long after an autosave-looking URL change we re-check that the anchor turn is still mounted. */
const AUTOSAVE_VERIFY_MS = 600;

type Listener = (prevUrl: string, url: string) => void;

class ChatNavigationTracker {
  private switches = 0;
  private lastUrl = window.location.href;
  private anchorTurn: HTMLElement | null = null;
  private verifyTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private busyProviders: Array<() => boolean> = [];
  private chatChangeListeners = new Set<Listener>();
  private autosaveListeners = new Set<Listener>();

  start(): void {
    if (this.pollTimer) return;
    this.lastUrl = window.location.href;
    this.pollTimer = setInterval(() => this.check(), POLL_MS);
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.pollTimer = null;
    this.verifyTimer = null;
    this.anchorTurn = null;
  }

  /** Returns a check that turns false once the user has switched to a different chat. */
  trackCurrentChat(): () => boolean {
    this.check();
    const switches = this.switches;
    return () => {
      this.check();
      return this.switches === switches;
    };
  }

  /** A busy chat (generating / tools running) is kept across an autosave even before any turn mounts. */
  addBusyProvider(fn: () => boolean): () => void {
    this.busyProviders.push(fn);
    return () => {
      this.busyProviders = this.busyProviders.filter(f => f !== fn);
    };
  }

  /** Fires on a real switch to a different chat (including a new_chat autosave that turned out not to be one). */
  onChatChange(fn: Listener): () => void {
    this.chatChangeListeners.add(fn);
    return () => this.chatChangeListeners.delete(fn);
  }

  /** Fires when `/prompts/new_chat` became `/prompts/<id>` in place (same chat, new URL). */
  onAutosave(fn: Listener): () => void {
    this.autosaveListeners.add(fn);
    return () => this.autosaveListeners.delete(fn);
  }

  /** Detect URL changes now. Safe to call as often as needed; returns true if a chat change was dispatched. */
  check(): boolean {
    if (!this.anchorTurn || !this.anchorTurn.isConnected) {
      this.anchorTurn = getFirstChatTurn();
    }

    const url = window.location.href;
    if (url === this.lastUrl) return false;
    const prevUrl = this.lastUrl;
    this.lastUrl = url;
    if (isSamePathname(prevUrl, url)) return false;

    const anchor = this.anchorTurn;
    const busy = this.busyProviders.some(fn => {
      try {
        return fn();
      } catch {
        return false;
      }
    });

    if (isNewChatToSavedPromptTransition(prevUrl, url) && (anchor || busy)) {
      logger.debug(`new_chat autosave (${prevUrl} -> ${url}); keeping the current conversation`);
      this.emit(this.autosaveListeners, prevUrl, url);
      if (this.verifyTimer) clearTimeout(this.verifyTimer);
      this.verifyTimer = setTimeout(() => {
        this.verifyTimer = null;
        if (anchor && !anchor.isConnected) {
          logger.debug('Anchor turn unmounted after the new_chat URL change; treating it as a chat switch');
          this.dispatchChatChange(prevUrl, url);
        }
      }, AUTOSAVE_VERIFY_MS);
      return false;
    }

    this.dispatchChatChange(prevUrl, url);
    return true;
  }

  private dispatchChatChange(prevUrl: string, url: string): void {
    if (this.verifyTimer) {
      clearTimeout(this.verifyTimer);
      this.verifyTimer = null;
    }
    this.anchorTurn = null;
    this.switches += 1;
    logger.debug(`Chat changed (${prevUrl} -> ${url})`);
    this.emit(this.chatChangeListeners, prevUrl, url);
  }

  private emit(listeners: Set<Listener>, prevUrl: string, url: string): void {
    for (const fn of Array.from(listeners)) {
      try {
        fn(prevUrl, url);
      } catch (err) {
        logger.error('Navigation listener failed:', err);
      }
    }
  }
}

export const chatNavigation = new ChatNavigationTracker();
