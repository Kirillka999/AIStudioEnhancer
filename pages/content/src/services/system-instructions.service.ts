/**
 * SystemInstructionsService
 *
 * Synchronizes MCP tool instructions directly into Google AI Studio's native
 * System Instructions field (`ms-system-instructions textarea`) instead of
 * polluting the chat messages.
 *
 * Preserves any user-authored system instructions outside the delimited
 * `<!-- AISTUDIO-ENHANCER:START --> ... <!-- AISTUDIO-ENHANCER:END -->` block.
 */

import { createLogger } from '@extension/shared/lib/logger';
import { useUIStore } from '../stores/ui.store';
import { useToolStore } from '../stores/tool.store';
import { generateInstructionsCompact } from './instruction-generator-compact';
import { generateInstructionsJson } from './instruction-generator-json';
import {
  AISTUDIO,
  findCloseRunSettingsButton,
  findOpenRunSettingsButton,
  getDialogCloseButton,
  getSystemInstructionsCard,
  getSystemInstructionsTextarea,
  isOnChatPage,
} from '../aistudio/dom';
import { chatNavigation } from '../aistudio/navigation';
import { health, htmlSnippet } from '../aistudio/health';

const logger = createLogger('SystemInstructionsService');

const START_MARKER = '<!-- AISTUDIO-ENHANCER:START -->';
const END_MARKER = '<!-- AISTUDIO-ENHANCER:END -->';
const HIDE_OVERLAY_CLASS = 'mcp-syncing-sys-instructions';
const HIDE_STYLE_ID = 'mcp-sys-instructions-sync-style';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function setAngularTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (setter) {
    setter.call(textarea, value);
  } else {
    textarea.value = value;
  }
  textarea.dispatchEvent(
    new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: value }),
  );
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
}

function stripMcpBlock(existing: string): string {
  const startIdx = existing.indexOf(START_MARKER);
  const endIdx = existing.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return existing;
  }
  const before = existing.slice(0, startIdx).trimEnd();
  const after = existing.slice(endIdx + END_MARKER.length).trimStart();
  if (before && after) return `${before}\n\n${after}`;
  return before || after;
}

function mergeMcpBlock(existing: string, mcpInstructions: string | null): string {
  const cleaned = stripMcpBlock(existing).trim();
  if (!mcpInstructions || !mcpInstructions.trim()) {
    return cleaned;
  }
  const block = `${START_MARKER}\n${mcpInstructions.trim()}\n${END_MARKER}`;
  if (!cleaned) return block;
  return `${cleaned}\n\n${block}`;
}

function isPlaceholderNoTools(text: string): boolean {
  const trimmed = text.trim();
  return !trimmed || trimmed.startsWith('# No tools available');
}

/** The System Instructions card, once it shows `text` (or the empty state when there is none). */
function findCardShowing(text: string): HTMLElement | null {
  const card = getSystemInstructionsCard();
  const squash = (s: string) => s.replace(/\s+/g, '');
  const shown = squash(card?.textContent ?? '');
  return card && (text ? shown.includes(squash(text)) : !shown.includes(squash(START_MARKER))) ? card : null;
}

export class SystemInstructionsService {
  private static instance: SystemInstructionsService | null = null;
  private isInitialized = false;
  private syncChain: Promise<boolean> = Promise.resolve(true);
  /** Chat URL -> the MCP instructions known to be saved there. */
  private lastSyncedByUrl = new Map<string, string>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeUI: (() => void) | null = null;
  private unsubscribeTools: (() => void) | null = null;
  private navigationUnsubscribers: Array<() => void> = [];

  static getInstance(): SystemInstructionsService {
    if (!SystemInstructionsService.instance) {
      SystemInstructionsService.instance = new SystemInstructionsService();
    }
    return SystemInstructionsService.instance;
  }

  private ensureHideStyleInjected(): void {
    if (document.getElementById(HIDE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = HIDE_STYLE_ID;
    style.textContent = `
      ${AISTUDIO.overlayLayers.sel
        .split(', ')
        .map(sel => `html.${HIDE_OVERLAY_CLASS} ${sel}`)
        .join(',\n      ')} {
        opacity: 0 !important;
        pointer-events: none !important;
        transition: none !important;
        animation: none !important;
      }
    `;
    document.head.appendChild(style);
  }

  /**
   * Build the latest instructions string directly from the current tool & UI stores.
   */
  public getCurrentInstructions(): string {
    const toolState = useToolStore.getState();
    const uiState = useUIStore.getState();
    const enabledTools = toolState.availableTools
      .filter(t => toolState.isToolEnabled(t.name))
      .map(t => ({
        name: t.name,
        description: t.description || '',
        schema: typeof t.schema === 'string' ? t.schema : JSON.stringify(t.schema || t.input_schema || {}),
      }));

    if (enabledTools.length === 0) {
      return '';
    }

    const prefs = uiState.preferences;
    return prefs.promptMode === 'full'
      ? generateInstructionsJson(enabledTools, prefs.customInstructions, prefs.customInstructionsEnabled)
      : generateInstructionsCompact(enabledTools, prefs.customInstructions, prefs.customInstructionsEnabled);
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;
    this.ensureHideStyleInjected();

    this.unsubscribeUI = useUIStore.subscribe((state, prevState) => {
      if (state.mcpEnabled !== prevState.mcpEnabled) {
        this.scheduleAutoSync(250, true);
        return;
      }
      if (
        state.preferences.promptMode !== prevState.preferences.promptMode ||
        state.preferences.customInstructions !== prevState.preferences.customInstructions ||
        state.preferences.customInstructionsEnabled !== prevState.preferences.customInstructionsEnabled
      ) {
        this.scheduleAutoSync(400);
      }
    });

    this.unsubscribeTools = useToolStore.subscribe((state, prevState) => {
      if (state.availableTools !== prevState.availableTools || state.enabledTools !== prevState.enabledTools) {
        this.scheduleAutoSync(700);
      }
    });

    this.navigationUnsubscribers = [
      // Google Drive's first autosave of `new_chat` keeps the same chat: its instructions are still in place.
      chatNavigation.onAutosave((prevUrl, url) => {
        const synced = this.lastSyncedByUrl.get(prevUrl);
        if (synced !== undefined) this.lastSyncedByUrl.set(url, synced);
      }),
      // A different chat has its own System Instructions: re-sync once it has mounted.
      chatNavigation.onChatChange((_prevUrl, url) => {
        this.lastSyncedByUrl.delete(url);
        this.scheduleAutoSync(1000);
      }),
    ];

    // Initial sync after AI Studio UI finishes mounting
    this.scheduleAutoSync(1500);
    logger.debug('SystemInstructionsService initialized');
  }

  public cleanup(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.navigationUnsubscribers.forEach(fn => fn());
    this.navigationUnsubscribers = [];
    this.unsubscribeUI?.();
    this.unsubscribeTools?.();
    this.unsubscribeUI = null;
    this.unsubscribeTools = null;
    this.isInitialized = false;
  }

  public scheduleAutoSync(delayMs = 600, force = false): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.syncIfNeeded(force).catch(err => {
        logger.debug('Auto-sync skipped/failed:', err);
      });
    }, delayMs);
  }

  /**
   * Ensure System Instructions match the current MCP state for this chat URL.
   * Called automatically on tool/state changes and before sending a user message.
   */
  public async syncIfNeeded(force = false): Promise<boolean> {
    const mcpEnabled = useUIStore.getState().mcpEnabled;
    const rawInstructions = mcpEnabled ? this.getCurrentInstructions() : '';
    const effective = mcpEnabled && !isPlaceholderNoTools(rawInstructions) ? rawInstructions.trim() : '';

    // Avoid opening the dialog on initial page load if MCP has no tools yet and we never synced anything
    const prevSynced = this.lastSyncedByUrl.get(window.location.href);
    if (!force && !effective && !prevSynced) {
      return true;
    }

    if (!force && prevSynced === effective) {
      return true;
    }

    return this.enqueueSync(effective);
  }

  /**
   * Explicit user-triggered sync (e.g. from MCP popover or sidebar button).
   */
  public async syncNow(overrideInstructions?: string): Promise<boolean> {
    const text = overrideInstructions !== undefined ? overrideInstructions : this.getCurrentInstructions();
    const effective = !isPlaceholderNoTools(text) ? text.trim() : '';
    if (!effective) return false;
    return this.enqueueSync(effective);
  }

  private enqueueSync(effectiveInstructions: string): Promise<boolean> {
    this.syncChain = this.syncChain.catch(() => false).then(() => this.performDomSync(effectiveInstructions));
    return this.syncChain;
  }

  private async waitForElement<T extends Element>(find: () => T | null, timeoutMs = 1500): Promise<T | null> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const el = find();
      if (el) return el;
      await sleep(40);
    }
    return null;
  }

  private async waitForElementGone(find: () => Element | null, timeoutMs = 1000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!find()) return;
      await sleep(40);
    }
  }

  private async performDomSync(effectiveInstructions: string): Promise<boolean> {
    // The hidden dialog takes the focus when it opens: give it back at once, the user may be typing.
    const prevActive = document.activeElement as HTMLElement | null;
    const keepFocus = (e: FocusEvent) => {
      if ((e.target as Element).closest?.(AISTUDIO.dialog.sel)) prevActive?.focus({ preventScroll: true });
    };

    const alreadyOpenTa = getSystemInstructionsTextarea();
    let openedDialog = false;
    let openedRightPanel = false;

    try {
      let sysTa = alreadyOpenTa;

      if (!sysTa) {
        let cardBtn = getSystemInstructionsCard();

        if (!cardBtn) {
          const openPanelBtn = findOpenRunSettingsButton();
          if (openPanelBtn) {
            openPanelBtn.click();
            openedRightPanel = true;
            cardBtn = await this.waitForElement(getSystemInstructionsCard, 1200);
          }
        }

        if (!cardBtn) {
          logger.debug('System instructions card button not present on current page');
          if (isOnChatPage()) {
            health.report(
              'system-instructions-sync',
              'fail',
              openedRightPanel
                ? 'Opened Run settings, but the System Instructions card button did not appear'
                : 'Could not find the button that opens Run settings, nor the System Instructions card',
            );
          }
          return false;
        }

        // Hide overlay visually while we programmatically open, write, and close
        this.ensureHideStyleInjected();
        document.documentElement.classList.add(HIDE_OVERLAY_CLASS);

        document.addEventListener('focusin', keepFocus, true);
        cardBtn.click();
        openedDialog = true;
        sysTa = await this.waitForElement(getSystemInstructionsTextarea, 1500);
      }

      if (!sysTa) {
        logger.warn('System instructions textarea did not mount after clicking card');
        health.report(
          'system-instructions-sync',
          'fail',
          'Clicked the System Instructions card, but its textarea did not appear',
          htmlSnippet(document.querySelector(AISTUDIO.dialog.sel)),
        );
        return false;
      }

      const chatUrl = window.location.href;
      const currentVal = sysTa.value || '';
      const nextVal = mergeMcpBlock(currentVal, effectiveInstructions || null);

      if (nextVal !== currentVal) {
        setAngularTextareaValue(sysTa, nextVal);
        logger.debug(`Updated AI Studio System Instructions (${nextVal.length} chars)`);
      }

      let closedDialog = true;
      if (openedDialog) {
        const closeBtn = getDialogCloseButton();
        if (closeBtn) {
          closeBtn.click();
          await this.waitForElementGone(getSystemInstructionsTextarea, 900);
        } else {
          closedDialog = false;
        }
      }

      // The card shows what is stored for this chat. Text that was already there needs no check.
      const saved =
        nextVal === currentVal || (await this.waitForElement(() => findCardShowing(nextVal), 1000)) !== null;
      if (saved) {
        this.lastSyncedByUrl.set(chatUrl, effectiveInstructions);
        health.report(
          'system-instructions-sync',
          closedDialog ? 'ok' : 'warn',
          closedDialog ? 'Last sync succeeded' : 'Synced, but could not find the dialog close button',
        );
      } else {
        health.report(
          'system-instructions-sync',
          'fail',
          'Wrote the System Instructions, but their card in Run settings does not show the new text',
          htmlSnippet(getSystemInstructionsCard()),
        );
      }

      if (openedRightPanel) {
        const closePanelBtn = findCloseRunSettingsButton();
        if (closePanelBtn) closePanelBtn.click();
        else logger.warn('Could not find the button to close the Run settings panel after syncing');
      }

      return saved;
    } catch (error) {
      logger.error('Failed to sync System Instructions:', error);
      return false;
    } finally {
      document.documentElement.classList.remove(HIDE_OVERLAY_CLASS);
      document.removeEventListener('focusin', keepFocus, true);
    }
  }
}

export const systemInstructionsService = SystemInstructionsService.getInstance();
