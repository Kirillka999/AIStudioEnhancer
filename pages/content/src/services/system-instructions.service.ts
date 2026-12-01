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
import { isNewChatToSavedPromptTransition, isSamePathname } from '../utils/aistudio-url';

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
  textarea.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: value }));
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

export class SystemInstructionsService {
  private static instance: SystemInstructionsService | null = null;
  private isInitialized = false;
  private syncChain: Promise<boolean> = Promise.resolve(true);
  private lastSyncedSignatureByUrl = new Map<string, string>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeUI: (() => void) | null = null;
  private unsubscribeTools: (() => void) | null = null;
  private urlPollTimer: ReturnType<typeof setInterval> | null = null;
  private lastUrl = '';
  private anchorTurnEl: HTMLElement | null = null;
  private navVerifyTimer: ReturnType<typeof setTimeout> | null = null;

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
      html.${HIDE_OVERLAY_CLASS} .cdk-overlay-container,
      html.${HIDE_OVERLAY_CLASS} .cdk-overlay-backdrop,
      html.${HIDE_OVERLAY_CLASS} mat-dialog-container {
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
    this.lastUrl = window.location.href;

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

    // Detect SPA navigation (e.g. clicking "New chat" or switching prompts)
    this.urlPollTimer = setInterval(() => {
      if (!this.anchorTurnEl || !document.contains(this.anchorTurnEl)) {
        this.anchorTurnEl = document.querySelector<HTMLElement>('ms-chat-turn');
      }
      const current = window.location.href;
      if (current !== this.lastUrl) {
        const prev = this.lastUrl;
        this.lastUrl = current;
        if (isSamePathname(prev, current)) {
          return;
        }
        const currentAnchor =
          this.anchorTurnEl && document.contains(this.anchorTurnEl)
            ? this.anchorTurnEl
            : document.querySelector<HTMLElement>('ms-chat-turn');
        if (isNewChatToSavedPromptTransition(prev, current) && currentAnchor) {
          // Carry over synced signature across Google Drive first-autosave of `new_chat`
          const prevSig = this.lastSyncedSignatureByUrl.get(prev);
          if (prevSig) {
            this.lastSyncedSignatureByUrl.set(current, prevSig);
          }
          if (this.navVerifyTimer) clearTimeout(this.navVerifyTimer);
          this.navVerifyTimer = setTimeout(() => {
            this.navVerifyTimer = null;
            if (!document.contains(currentAnchor)) {
              this.anchorTurnEl = null;
              this.lastSyncedSignatureByUrl.delete(current);
              this.scheduleAutoSync(400);
            }
          }, 600);
          return;
        }
        this.anchorTurnEl = null;
        this.lastSyncedSignatureByUrl.delete(current);
        this.scheduleAutoSync(1000);
      }
    }, 1000);

    // Initial sync after AI Studio UI finishes mounting
    this.scheduleAutoSync(1500);
    logger.debug('SystemInstructionsService initialized');
  }

  public cleanup(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.urlPollTimer) {
      clearInterval(this.urlPollTimer);
      this.urlPollTimer = null;
    }
    if (this.navVerifyTimer) {
      clearTimeout(this.navVerifyTimer);
      this.navVerifyTimer = null;
    }
    this.anchorTurnEl = null;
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
    const urlKey = window.location.href;
    const prevSynced = this.lastSyncedSignatureByUrl.get(urlKey);
    if (!force && !effective && !prevSynced) {
      return true;
    }

    const signature = `${mcpEnabled ? '1' : '0'}:${effective.length}:${effective.slice(0, 64)}:${effective.slice(-64)}`;
    if (!force && prevSynced === signature) {
      return true;
    }

    return this.enqueueSync(effective, urlKey, signature);
  }

  /**
   * Explicit user-triggered sync (e.g. from MCP popover or sidebar button).
   */
  public async syncNow(overrideInstructions?: string): Promise<boolean> {
    const text = overrideInstructions !== undefined ? overrideInstructions : this.getCurrentInstructions();
    const effective = !isPlaceholderNoTools(text) ? text.trim() : '';
    if (!effective) return false;
    const urlKey = window.location.href;
    const signature = `1:${effective.length}:${effective.slice(0, 64)}:${effective.slice(-64)}`;
    return this.enqueueSync(effective, urlKey, signature);
  }

  private enqueueSync(effectiveInstructions: string, urlKey: string, signature: string): Promise<boolean> {
    this.syncChain = this.syncChain
      .catch(() => false)
      .then(() => this.performDomSync(effectiveInstructions, urlKey, signature));
    return this.syncChain;
  }

  private async waitForElement<T extends Element>(selector: string, timeoutMs = 1500): Promise<T | null> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const el = document.querySelector<T>(selector);
      if (el) return el;
      await sleep(40);
    }
    return null;
  }

  private async waitForElementGone(selector: string, timeoutMs = 1000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!document.querySelector(selector)) return;
      await sleep(40);
    }
  }

  private findOpenRunSettingsButton(): HTMLButtonElement | null {
    const candidates = document.querySelectorAll<HTMLButtonElement>(
      'button[aria-label*="run settings" i], button[aria-label*="Show run settings" i], button.runsettings-toggle-button',
    );
    for (const btn of candidates) {
      const label = (btn.getAttribute('aria-label') || '').toLowerCase();
      if (!label.includes('close')) return btn;
    }
    // Locale-independent fallback: button whose icon is `tune`
    const icons = document.querySelectorAll<HTMLElement>('button .material-symbols-outlined');
    for (const icon of icons) {
      if (icon.textContent?.trim() === 'tune') {
        const btn = icon.closest('button');
        if (btn) return btn;
      }
    }
    return null;
  }

  private async performDomSync(effectiveInstructions: string, urlKey: string, signature: string): Promise<boolean> {
    // Preserve user focus (e.g. if user is typing in our isolated composer)
    const prevActive = document.activeElement as HTMLElement | null;

    const alreadyOpenTa = document.querySelector<HTMLTextAreaElement>('ms-system-instructions textarea');
    let openedDialog = false;
    let openedRightPanel = false;

    try {
      let sysTa = alreadyOpenTa;

      if (!sysTa) {
        let cardBtn = document.querySelector<HTMLButtonElement>('button[data-test-system-instructions-card]');

        if (!cardBtn) {
          const openPanelBtn = this.findOpenRunSettingsButton();
          if (openPanelBtn) {
            openPanelBtn.click();
            openedRightPanel = true;
            cardBtn = await this.waitForElement<HTMLButtonElement>('button[data-test-system-instructions-card]', 1200);
          }
        }

        if (!cardBtn) {
          logger.debug('System instructions card button not present on current page');
          return false;
        }

        // Hide overlay visually while we programmatically open, write, and close
        this.ensureHideStyleInjected();
        document.documentElement.classList.add(HIDE_OVERLAY_CLASS);

        cardBtn.click();
        openedDialog = true;
        sysTa = await this.waitForElement<HTMLTextAreaElement>('ms-system-instructions textarea', 1500);
      }

      if (!sysTa) {
        logger.warn('System instructions textarea did not mount after clicking card');
        return false;
      }

      const currentVal = sysTa.value || '';
      const nextVal = mergeMcpBlock(currentVal, effectiveInstructions || null);

      if (nextVal !== currentVal) {
        setAngularTextareaValue(sysTa, nextVal);
        await sleep(160);
        logger.debug(`Updated AI Studio System Instructions (${nextVal.length} chars)`);
      }

      this.lastSyncedSignatureByUrl.set(urlKey, signature);

      if (openedDialog) {
        const closeBtn = document.querySelector<HTMLButtonElement>(
          'mat-dialog-container button[data-test-close-button], mat-dialog-container button[mat-dialog-close]',
        );
        if (closeBtn) {
          closeBtn.click();
          await this.waitForElementGone('ms-system-instructions textarea', 900);
        }
      }

      if (openedRightPanel) {
        const closePanelBtn = document.querySelector<HTMLButtonElement>(
          'ms-right-side-panel button[aria-label*="Close run settings" i]',
        );
        closePanelBtn?.click();
      }

      return true;
    } catch (error) {
      logger.error('Failed to sync System Instructions:', error);
      return false;
    } finally {
      document.documentElement.classList.remove(HIDE_OVERLAY_CLASS);
      if (prevActive && document.contains(prevActive) && document.activeElement !== prevActive) {
        try {
          prevActive.focus({ preventScroll: true });
        } catch {
          /* ignore focus restore failure */
        }
      }
    }
  }
}

export const systemInstructionsService = SystemInstructionsService.getInstance();
