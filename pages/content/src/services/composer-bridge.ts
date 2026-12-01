/**
 * ComposerBridge
 *
 * Separates the user's typing surface from Google AI Studio's native prompt
 * textarea so autonomous MCP tool results never touch, overwrite, flash in,
 * or submit the user's draft text.
 *
 * - Mounts a dedicated user <textarea data-mcp-user-composer="true"> inside
 *   AI Studio's `.prompt-box-container .textarea-row .text-wrapper`.
 * - Visually hides the native `textarea[formcontrolname="promptText"]` and
 *   reserves it strictly as a serialized transport channel for sending both
 *   user prompts and automatic `<function_result>` batches.
 * - Intercepts Cmd/Ctrl+Enter and `ms-run-button` clicks (while passing native
 *   Stop clicks straight through when Gemini is generating).
 * - Queues user messages submitted while tools are executing or Gemini is
 *   generating, displaying a sleek Shadow DOM queue + tool status bar above
 *   the composer with Edit / Cancel controls, and auto-flushes once idle.
 */

import { createLogger } from '@extension/shared/lib/logger';
import { systemInstructionsService } from './system-instructions.service';
import { useUIStore } from '../stores/ui.store';

const logger = createLogger('ComposerBridge');

const STYLE_ID = 'mcp-composer-bridge-styles';
const BAR_HOST_ID = 'mcp-composer-bar-host';
const OVERRIDE_BTN_ID = 'ase-run-override-btn';
const RUN_HOST_HIDDEN_CLASS = 'ase-run-host-hidden';
const USER_TEXTAREA_ATTR = 'data-mcp-user-composer';
const NATIVE_HIDDEN_CLASS = 'mcp-native-transport-hidden';
const CAN_SEND_ATTR = 'data-mcp-user-has-text';

export interface QueuedUserMessage {
  id: string;
  text: string;
  createdAt: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function setNativeTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (setter) {
    setter.call(textarea, value);
  } else {
    textarea.value = value;
  }
  textarea.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: value }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
}

function isDarkModeActive(): boolean {
  if (document.documentElement.classList.contains('dark-theme') || document.body.classList.contains('dark-theme')) {
    return true;
  }
  const bg = window.getComputedStyle(document.body).backgroundColor;
  const match = bg.match(/\d+/g);
  if (match && match.length >= 3) {
    const [r, g, b] = match.map(Number);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (luminance < 0.45) return true;
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export class ComposerBridge {
  private static instance: ComposerBridge | null = null;

  private isInitialized = false;
  private userTextarea: HTMLTextAreaElement | null = null;
  private barHost: HTMLDivElement | null = null;
  private barShadow: ShadowRoot | null = null;

  private queuedMessages: QueuedUserMessage[] = [];
  private isToolsRunningFn: () => boolean = () => false;
  private cancelToolsFn: () => void = () => {};
  private beforeUserSubmitHook: (() => Promise<void>) | null = null;
  private isDictatingFn: () => boolean = () => false;
  private lastSttPartial = '';
  private unsubscribeUIStore: (() => void) | null = null;
  private overrideBtn: HTMLButtonElement | null = null;
  private lastOverrideMode: 'none' | 'stop' | 'run' = 'none';

  private isSending = false;
  private isInternalSubmitClick = false;
  private sendChain: Promise<boolean> = Promise.resolve(true);

  private domObserver: MutationObserver | null = null;
  private observerThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  private ensureInterval: ReturnType<typeof setInterval> | null = null;
  private captureClickHandler: ((e: MouseEvent) => void) | null = null;
  private captureFocusHandler: ((e: FocusEvent) => void) | null = null;
  private savedDraft = '';
  private lastUrl = '';

  static getInstance(): ComposerBridge {
    if (!ComposerBridge.instance) {
      ComposerBridge.instance = new ComposerBridge();
    }
    return ComposerBridge.instance;
  }

  public setToolsRunningProvider(fn: () => boolean): void {
    this.isToolsRunningFn = fn;
  }

  public setToolsCancelHandler(fn: () => void): void {
    this.cancelToolsFn = fn;
  }

  public setBeforeUserSubmitHook(fn: (() => Promise<void>) | null): void {
    this.beforeUserSubmitHook = fn;
  }

  public setIsDictatingProvider(fn: () => boolean): void {
    this.isDictatingFn = fn;
  }

  public prepareDictationLeadingSpace(): void {
    this.mountIfPossible();
    const ta = this.getUserTextarea();
    if (!ta) return;
    if (ta.value.length > 0 && !ta.value.endsWith(' ') && !ta.value.endsWith('\n')) {
      ta.value += ' ';
      this.savedDraft = ta.value;
      this.syncUserTextareaHeight(ta);
      this.syncCanSendAttr(ta);
    }
    this.lastSttPartial = '';
    this.focusUserComposerAtEnd();
  }

  public applySttPartial(newPartial: string): void {
    this.mountIfPossible();
    const ta = this.getUserTextarea();
    if (!ta) return;

    let current = ta.value;
    if (this.lastSttPartial && current.endsWith(this.lastSttPartial)) {
      current = current.slice(0, current.length - this.lastSttPartial.length);
    }

    if (newPartial === '') {
      this.lastSttPartial = '';
    } else {
      current += newPartial;
      this.lastSttPartial = newPartial;
    }

    ta.value = current;
    this.savedDraft = current;
    this.syncUserTextareaHeight(ta);
    this.syncCanSendAttr(ta);
    ta.selectionStart = current.length;
    ta.selectionEnd = current.length;
    ta.scrollTop = ta.scrollHeight;
  }

  public commitSttText(deltaText: string): void {
    this.mountIfPossible();
    const ta = this.getUserTextarea();
    if (!ta) return;

    let current = ta.value;
    if (this.lastSttPartial && current.endsWith(this.lastSttPartial)) {
      current = current.slice(0, current.length - this.lastSttPartial.length);
    }
    this.lastSttPartial = '';
    current += deltaText;

    ta.value = current;
    this.savedDraft = current;
    this.syncUserTextareaHeight(ta);
    this.syncCanSendAttr(ta);
    ta.selectionStart = current.length;
    ta.selectionEnd = current.length;
    ta.scrollTop = ta.scrollHeight;
  }

  public resetSttPartial(): void {
    this.lastSttPartial = '';
  }

  public focusUserComposerAtEnd(): void {
    const ta = this.getUserTextarea();
    if (!ta || !document.contains(ta)) return;
    try {
      ta.focus({ preventScroll: true });
      ta.selectionStart = ta.value.length;
      ta.selectionEnd = ta.value.length;
      ta.scrollTop = ta.scrollHeight;
    } catch {
      // ignore focus failure
    }
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;
    this.lastUrl = window.location.href;

    this.injectStyles();
    this.mountIfPossible();
    this.setupGlobalInterceptors();
    this.setupObservers();

    this.unsubscribeUIStore = useUIStore.subscribe((state, prevState) => {
      if (state.messageQueuesEnabled !== prevState.messageQueuesEnabled) {
        if (!state.messageQueuesEnabled && this.queuedMessages.length > 0) {
          // Restore queued messages back to the user's draft so nothing is lost
          const restored = this.queuedMessages.map(m => m.text).join('\n');
          this.queuedMessages = [];
          const ta = this.getUserTextarea();
          if (ta) {
            ta.value = ta.value ? `${restored}\n${ta.value}` : restored;
            this.savedDraft = ta.value;
            this.syncUserTextareaHeight(ta);
            this.syncCanSendAttr(ta);
          }
          this.renderBar();
        }
        this.syncRunButtonPresentation();
      }
    });

    logger.debug('ComposerBridge initialized');
  }

  public cleanup(): void {
    this.unsubscribeUIStore?.();
    this.unsubscribeUIStore = null;
    this.domObserver?.disconnect();
    this.domObserver = null;
    if (this.observerThrottleTimer) {
      clearTimeout(this.observerThrottleTimer);
      this.observerThrottleTimer = null;
    }
    if (this.ensureInterval) {
      clearInterval(this.ensureInterval);
      this.ensureInterval = null;
    }
    if (this.captureClickHandler) {
      document.removeEventListener('click', this.captureClickHandler, true);
      this.captureClickHandler = null;
    }
    if (this.captureFocusHandler) {
      document.removeEventListener('focusin', this.captureFocusHandler, true);
      this.captureFocusHandler = null;
    }

    const nativeTa = this.getNativeTextarea();
    if (nativeTa) {
      nativeTa.classList.remove(NATIVE_HIDDEN_CLASS);
      nativeTa.removeAttribute('aria-hidden');
      nativeTa.tabIndex = 0;
    }

    document.querySelectorAll(`ms-run-button.${RUN_HOST_HIDDEN_CLASS}`).forEach(el => {
      el.classList.remove(RUN_HOST_HIDDEN_CLASS);
    });
    this.overrideBtn?.remove();
    this.overrideBtn = null;
    this.lastOverrideMode = 'none';

    this.userTextarea?.remove();
    this.userTextarea = null;
    this.barHost?.remove();
    this.barHost = null;
    this.barShadow = null;
    this.isInitialized = false;
  }

  public getNativeTextarea(): HTMLTextAreaElement | null {
    return document.querySelector<HTMLTextAreaElement>(
      `textarea[formcontrolname="promptText"]:not([${USER_TEXTAREA_ATTR}])`,
    );
  }

  public getUserTextarea(): HTMLTextAreaElement | null {
    if (this.userTextarea && document.contains(this.userTextarea)) {
      return this.userTextarea;
    }
    return document.querySelector<HTMLTextAreaElement>(`textarea[${USER_TEXTAREA_ATTR}="true"]`);
  }

  public getRunButton(): HTMLButtonElement | null {
    return document.querySelector<HTMLButtonElement>('ms-run-button button');
  }

  /**
   * Locale-independent check for whether Google AI Studio is currently generating a model response.
   * When generating, `ms-run-button` replaces `.run-button-label` with a `progress_activity` icon + Stop label.
   */
  public isModelGenerating(): boolean {
    const runBtn = this.getRunButton();
    if (!runBtn) return false;
    const hasProgressIcon = Array.from(runBtn.querySelectorAll('.material-symbols-outlined')).some(
      el => el.textContent?.trim() === 'progress_activity',
    );
    if (hasProgressIcon) return true;
    // Secondary check: idle button always has `.run-button-label`
    const hasRunLabel = Boolean(runBtn.querySelector('.run-button-label'));
    return !hasRunLabel;
  }

  public isBusy(): boolean {
    return this.isSending || this.isModelGenerating() || this.isToolsRunningFn();
  }

  public getQueuedMessages(): QueuedUserMessage[] {
    return [...this.queuedMessages];
  }

  /**
   * Synchronize the visual Run / Stop button state based on `messageQueuesEnabled`,
   * whether Gemini is generating, whether MCP tools are running, and whether the user
   * has text in the draft input.
   */
  public syncRunButtonPresentation(): void {
    const runHost = document.querySelector<HTMLElement>('ms-run-button');
    if (!runHost || !runHost.parentElement) return;

    const queuesOn = useUIStore.getState().messageQueuesEnabled;
    const modelGenerating = this.isModelGenerating();
    const toolsBusy = this.isToolsRunningFn() || this.isSending;
    const userTa = this.getUserTextarea();
    const hasUserText = Boolean(userTa && userTa.value.trim().length > 0) || this.isDictatingFn();

    let desiredMode: 'none' | 'stop' | 'run' = 'none';

    if (queuesOn) {
      // With Message queues enabled:
      // - When busy (generating or running tools): Run button is always active & queues on click.
      // - When idle: native ms-run-button handles normal Run.
      if (modelGenerating || toolsBusy) {
        desiredMode = 'run';
      }
    } else {
      // With Message queues disabled (original AI Studio behavior):
      // - While model generates: native ms-run-button already renders spinner + Stop.
      // - While MCP tools execute (after model turn finished): show identical spinner + Stop
      //   override button that cancels the active tool batch on click.
      if (!modelGenerating && toolsBusy) {
        desiredMode = 'stop';
      }
    }

    if (desiredMode === 'none') {
      if (runHost.classList.contains(RUN_HOST_HIDDEN_CLASS)) {
        runHost.classList.remove(RUN_HOST_HIDDEN_CLASS);
      }
      if (this.overrideBtn && document.contains(this.overrideBtn) && this.overrideBtn.style.display !== 'none') {
        this.overrideBtn.style.display = 'none';
      }
      this.lastOverrideMode = 'none';
      return;
    }

    // Ensure override button exists right next to `ms-run-button`
    let btn = this.overrideBtn;
    if (!btn || !document.contains(btn) || btn.parentElement !== runHost.parentElement) {
      document.getElementById(OVERRIDE_BTN_ID)?.remove();
      btn = document.createElement('button');
      btn.id = OVERRIDE_BTN_ID;
      btn.type = 'button';
      btn.className = 'ase-run-override-btn';
      btn.addEventListener('click', (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.lastOverrideMode === 'stop') {
          this.cancelToolsFn();
          this.syncRunButtonPresentation();
        } else if (this.lastOverrideMode === 'run') {
          void this.handleUserSubmit();
        }
      });
      runHost.insertAdjacentElement('afterend', btn);
      this.overrideBtn = btn;
      this.lastOverrideMode = 'none';
    }

    if (!runHost.classList.contains(RUN_HOST_HIDDEN_CLASS)) {
      runHost.classList.add(RUN_HOST_HIDDEN_CLASS);
    }
    if (btn.style.display !== 'inline-flex') {
      btn.style.display = 'inline-flex';
    }

    if (desiredMode === 'stop') {
      if (this.lastOverrideMode !== 'stop') {
        btn.setAttribute('aria-label', 'Stop');
        if (btn.hasAttribute('aria-disabled')) btn.removeAttribute('aria-disabled');
        if (btn.classList.contains('ase-run-override-btn--muted')) {
          btn.classList.remove('ase-run-override-btn--muted');
        }
        btn.innerHTML =
          '<span class="material-symbols-outlined notranslate ase-run-spinner" aria-hidden="true">progress_activity</span>' +
          '<span>Stop</span>';
        this.lastOverrideMode = 'stop';
      }
    } else {
      // desiredMode === 'run'
      const isMac = /mac/i.test(navigator.platform || navigator.userAgent);
      if (this.lastOverrideMode !== 'run') {
        btn.setAttribute('aria-label', 'Run');
        btn.innerHTML =
          '<span>Run</span>' +
          (isMac
            ? '<span class="material-symbols-outlined notranslate ase-run-key-icon" aria-hidden="true">keyboard_command_key</span>'
            : '<span class="ase-run-key-text" aria-hidden="true">Ctrl</span>') +
          '<span class="material-symbols-outlined notranslate ase-run-key-icon" aria-hidden="true">keyboard_return</span>';
        this.lastOverrideMode = 'run';
      }
      if (hasUserText) {
        if (btn.hasAttribute('aria-disabled')) btn.removeAttribute('aria-disabled');
        if (btn.classList.contains('ase-run-override-btn--muted')) {
          btn.classList.remove('ase-run-override-btn--muted');
        }
      } else {
        if (btn.getAttribute('aria-disabled') !== 'true') btn.setAttribute('aria-disabled', 'true');
        if (!btn.classList.contains('ase-run-override-btn--muted')) {
          btn.classList.add('ase-run-override-btn--muted');
        }
      }
    }
  }

  /**
   * Insert text into the user's draft textarea (for explicit user-initiated UI actions, never for auto tool results).
   */
  public insertIntoUserDraft(text: string): boolean {
    this.mountIfPossible();
    const ta = this.getUserTextarea();
    if (!ta) return false;
    ta.value = ta.value ? `${ta.value}\n\n${text}` : text;
    this.savedDraft = ta.value;
    this.syncUserTextareaHeight(ta);
    this.syncCanSendAttr(ta);
    ta.focus();
    return true;
  }

  /**
   * Send a system-generated message (e.g. combined `<function_result>` batch) through the hidden native
   * transport channel without touching the user's draft textarea or losing their focus/cursor.
   */
  public sendSystemMessage(text: string): Promise<boolean> {
    if (!text.trim()) return Promise.resolve(false);
    this.sendChain = this.sendChain
      .catch(() => false)
      .then(() => this.sendViaNativeTransport(text, { isSystem: true }));
    return this.sendChain;
  }

  /**
   * Flush the next queued user message once Gemini and all MCP tools are idle.
   */
  public async flushQueueIfIdle(): Promise<boolean> {
    if (!useUIStore.getState().messageQueuesEnabled) return false;
    if (this.queuedMessages.length === 0) return false;
    if (this.isBusy()) return false;

    const next = this.queuedMessages.shift();
    if (!next) return false;
    this.renderBar();

    logger.debug(`Flushing queued user message (${next.text.length} chars)`);
    await systemInstructionsService.syncIfNeeded();

    const sent = await this.enqueueTransportSend(next.text, { isSystem: false });
    if (!sent) {
      // Restore to front of queue if transport failed
      this.queuedMessages.unshift(next);
      this.renderBar();
    }
    return sent;
  }

  private enqueueTransportSend(text: string, opts: { isSystem: boolean }): Promise<boolean> {
    this.sendChain = this.sendChain
      .catch(() => false)
      .then(() => this.sendViaNativeTransport(text, opts));
    return this.sendChain;
  }

  private injectStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .prompt-box-container .text-wrapper {
        position: relative !important;
      }

      textarea[formcontrolname="promptText"].${NATIVE_HIDDEN_CLASS} {
        position: absolute !important;
        top: 0 !important;
        left: 0 !important;
        width: 100% !important;
        opacity: 0 !important;
        pointer-events: none !important;
        z-index: -1 !important;
        user-select: none !important;
      }

      textarea[${USER_TEXTAREA_ATTR}="true"] {
        position: relative;
        z-index: 2;
        display: block;
        width: 100%;
        min-height: 21px;
        max-height: 210px;
        padding: 0;
        margin: 0;
        border: 0;
        outline: none;
        resize: none;
        background: transparent;
        color: inherit;
        font-family: Inter, 'Google Sans', Roboto, sans-serif;
        font-size: 14px;
        line-height: 21px;
        box-sizing: border-box;
        overflow-y: auto;
      }

      textarea[${USER_TEXTAREA_ATTR}="true"]::placeholder {
        color: var(--color-on-surface-variant, #757575);
        opacity: 0.85;
      }

      .prompt-box-container[${CAN_SEND_ATTR}="true"] ms-run-button button[aria-disabled="true"] {
        pointer-events: auto !important;
        cursor: pointer !important;
        opacity: 1 !important;
        background-color: var(--ms-composer-send-bg, var(--color-v3-button-container, light-dark(#fff, #323232))) !important;
        border-color: var(--ms-composer-send-border, var(--color-v3-outline, light-dark(rgba(28, 28, 28, 0.17), #333))) !important;
        color: var(--ms-composer-send-fg, var(--color-v3-text-on-button, var(--color-v3-text, light-dark(#1c1c1c, #fcfcfc)))) !important;
      }

      .prompt-box-container[${CAN_SEND_ATTR}="true"] ms-run-button button[aria-disabled="true"]:hover,
      .prompt-box-container[${CAN_SEND_ATTR}="true"] ms-run-button button[aria-disabled="true"]:focus-visible {
        background-color: var(--ms-composer-send-bg-hover, var(--color-v3-button-container-high, light-dark(#eaeaea, #424242))) !important;
      }

      .prompt-box-container[${CAN_SEND_ATTR}="true"] ms-run-button button[aria-disabled="true"]:active {
        background-color: var(--ms-composer-send-bg-active, var(--ms-composer-send-bg, var(--color-v3-button-container-accent, light-dark(#dbeafe, #393f51)))) !important;
      }

      ms-run-button.${RUN_HOST_HIDDEN_CLASS} {
        display: none !important;
      }

      .ase-run-override-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 32px;
        min-width: 0;
        padding: 0 12px;
        margin: 0;
        border-radius: 12px;
        border: 1px solid var(--ms-composer-send-border, var(--color-v3-outline, light-dark(rgba(28, 28, 28, 0.17), #333)));
        background-color: var(--ms-composer-send-bg, var(--color-v3-button-container, light-dark(#fff, #323232)));
        color: var(--ms-composer-send-fg, var(--color-v3-text-on-button, var(--color-v3-text, light-dark(#1c1c1c, #fcfcfc))));
        font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 14px;
        font-weight: 500;
        line-height: 20px;
        cursor: pointer;
        user-select: none;
        box-sizing: border-box;
        transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
      }

      .ase-run-override-btn:not(.ase-run-override-btn--muted):hover,
      .ase-run-override-btn:not(.ase-run-override-btn--muted):focus-visible {
        background-color: var(--ms-composer-send-bg-hover, var(--color-v3-button-container-high, light-dark(#eaeaea, #424242)));
      }

      .ase-run-override-btn:not(.ase-run-override-btn--muted):active {
        background-color: var(--ms-composer-send-bg-active, var(--ms-composer-send-bg, var(--color-v3-button-container-accent, light-dark(#dbeafe, #393f51))));
      }

      .ase-run-override-btn--muted {
        border-color: var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.06), #262626));
        color: var(--color-v3-text-var, light-dark(rgba(28, 28, 28, 0.56), #8c8c8c));
        cursor: not-allowed;
      }

      .ase-run-key-icon {
        font-size: 15px !important;
        line-height: 15px !important;
        width: 15px;
        height: 15px;
      }

      .ase-run-key-text {
        font-size: 12px;
        line-height: 1;
        opacity: 0.85;
      }

      .ase-run-spinner {
        font-size: 16px !important;
        line-height: 16px !important;
        width: 16px;
        height: 16px;
        animation: ase-run-spin 1s linear infinite;
      }

      @keyframes ase-run-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
    `;
    document.head.appendChild(style);
  }

  private setupObservers(): void {
    this.domObserver = new MutationObserver(() => {
      if (this.observerThrottleTimer) return;
      this.observerThrottleTimer = setTimeout(() => {
        this.observerThrottleTimer = null;
        const currentUrl = window.location.href;
        if (currentUrl !== this.lastUrl) {
          this.lastUrl = currentUrl;
          // Clear pending queue on explicit navigation to a different chat
          if (this.queuedMessages.length > 0) {
            this.queuedMessages = [];
          }
          this.savedDraft = '';
        }
        this.mountIfPossible();
        this.syncRunButtonPresentation();
      }, 100);
    });

    this.domObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    // Periodic safety check for Angular SPA view replacements
    this.ensureInterval = setInterval(() => {
      this.mountIfPossible();
      this.syncRunButtonPresentation();
    }, 500);
  }

  private setupGlobalInterceptors(): void {
    this.captureClickHandler = (e: MouseEvent) => {
      if (this.isInternalSubmitClick) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const runBtn = target.closest('ms-run-button button') as HTMLButtonElement | null;
      if (!runBtn) return;

      // Never intercept Stop button clicks while Gemini is generating!
      if (this.isModelGenerating()) {
        return;
      }

      const userTa = this.getUserTextarea();
      const hasUserText = Boolean(userTa && userTa.value.trim().length > 0);

      if (hasUserText || this.isDictatingFn()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void this.handleUserSubmit();
      } else if (this.isToolsRunningFn()) {
        // Prevent accidental empty click while tools are executing
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };

    document.addEventListener('click', this.captureClickHandler, true);

    // If AI Studio (e.g. Angular click/autofocus handlers on .prompt-box-container
    // or post-submit cleanup) focuses the hidden native textarea, immediately redirect
    // focus back to our isolated user textarea — even during background sends.
    this.captureFocusHandler = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.matches?.(`textarea[formcontrolname="promptText"]:not([${USER_TEXTAREA_ATTR}])`)) {
        const userTa = this.getUserTextarea();
        if (userTa && document.contains(userTa) && document.activeElement !== userTa) {
          userTa.focus({ preventScroll: true });
        }
      }
    };
    document.addEventListener('focusin', this.captureFocusHandler, true);
  }

  private mountIfPossible(): void {
    const nativeTa = this.getNativeTextarea();
    if (!nativeTa) return;

    const wrapper = nativeTa.parentElement;
    const promptBox = nativeTa.closest('.prompt-box-container') as HTMLElement | null;
    if (!wrapper || !promptBox) return;

    // Hide native textarea cleanly
    if (!nativeTa.classList.contains(NATIVE_HIDDEN_CLASS)) {
      nativeTa.classList.add(NATIVE_HIDDEN_CLASS);
      nativeTa.setAttribute('aria-hidden', 'true');
      nativeTa.tabIndex = -1;
    }

    // Mount dedicated user textarea if not already present inside this wrapper
    let userTa = wrapper.querySelector<HTMLTextAreaElement>(`textarea[${USER_TEXTAREA_ATTR}="true"]`);
    if (!userTa) {
      userTa = document.createElement('textarea');
      userTa.setAttribute(USER_TEXTAREA_ATTR, 'true');
      userTa.rows = 1;
      userTa.placeholder = nativeTa.placeholder || 'Start typing a prompt to see what our models can do';
      userTa.setAttribute('aria-label', nativeTa.getAttribute('aria-label') || 'Enter a prompt');
      userTa.spellcheck = nativeTa.spellcheck;

      // Preserve any existing text typed before mount or across Angular re-render
      const initialDraft = nativeTa.value && !this.isSending ? nativeTa.value : this.savedDraft;
      if (initialDraft) {
        userTa.value = initialDraft;
        this.savedDraft = initialDraft;
        if (nativeTa.value && !this.isSending) {
          setNativeTextareaValue(nativeTa, '');
        }
      }

      // Mirror computed font/color from native textarea so it blends 100% seamlessly
      const computed = window.getComputedStyle(nativeTa);
      if (computed.fontFamily) userTa.style.fontFamily = computed.fontFamily;
      if (computed.fontSize) userTa.style.fontSize = computed.fontSize;
      if (computed.lineHeight) userTa.style.lineHeight = computed.lineHeight;
      if (computed.color) userTa.style.color = computed.color;

      // Stop mouse/focus/input events from bubbling to Angular's .prompt-box-container
      // handlers, which otherwise call nativeTextarea.focus() and steal focus away.
      for (const evName of [
        'pointerdown',
        'mousedown',
        'mouseup',
        'click',
        'dblclick',
        'focusin',
        'focusout',
        'beforeinput',
        'change',
        'keyup',
        'keypress',
      ]) {
        userTa.addEventListener(evName, (e: Event) => {
          e.stopPropagation();
        });
      }

      // Allow file/image paste to bubble up to AI Studio's [msfilecopypaste],
      // while keeping plain text paste isolated inside userTa.
      userTa.addEventListener('paste', (e: ClipboardEvent) => {
        const hasFiles = Boolean(e.clipboardData && e.clipboardData.files && e.clipboardData.files.length > 0);
        if (!hasFiles) {
          e.stopPropagation();
        }
      });

      userTa.addEventListener('input', (e: Event) => {
        e.stopPropagation();
        if (!userTa) return;
        this.savedDraft = userTa.value;
        this.syncUserTextareaHeight(userTa);
        this.syncCanSendAttr(userTa);
      });

      userTa.addEventListener('keydown', (e: KeyboardEvent) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          void this.handleUserSubmit();
          return;
        }
        e.stopPropagation();
      });

      wrapper.appendChild(userTa);
      this.userTextarea = userTa;
      this.syncUserTextareaHeight(userTa);
      this.syncCanSendAttr(userTa);
      logger.debug('Mounted isolated user composer textarea');
    } else {
      this.userTextarea = userTa;
      this.syncCanSendAttr(userTa);
    }

    // Mount Shadow DOM status & queue bar at the top of `.prompt-box-container`
    let host = promptBox.querySelector<HTMLDivElement>(`#${BAR_HOST_ID}`);
    if (!host) {
      host = document.createElement('div');
      host.id = BAR_HOST_ID;
      host.style.display = 'block';
      host.style.width = '100%';
      promptBox.prepend(host);
      this.barHost = host;
      this.barShadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
      this.renderBar();
    } else {
      this.barHost = host;
      this.barShadow = host.shadowRoot;
    }
  }

  private syncUserTextareaHeight(ta: HTMLTextAreaElement): void {
    ta.style.height = '21px';
    const nextHeight = Math.min(210, Math.max(21, ta.scrollHeight));
    ta.style.height = `${nextHeight}px`;
  }

  public syncCanSendState(): void {
    const ta = this.getUserTextarea();
    if (ta) {
      this.syncCanSendAttr(ta);
    } else {
      this.syncRunButtonPresentation();
    }
  }

  private syncCanSendAttr(ta: HTMLTextAreaElement): void {
    const promptBox = ta.closest('.prompt-box-container');
    if (promptBox) {
      const canSend = ta.value.trim().length > 0 || this.isDictatingFn();
      if (canSend) {
        if (promptBox.getAttribute(CAN_SEND_ATTR) !== 'true') {
          promptBox.setAttribute(CAN_SEND_ATTR, 'true');
        }
      } else if (promptBox.hasAttribute(CAN_SEND_ATTR)) {
        promptBox.removeAttribute(CAN_SEND_ATTR);
      }
    }
    this.syncRunButtonPresentation();
  }

  public async handleUserSubmit(): Promise<void> {
    const userTa = this.getUserTextarea();
    if (!userTa) return;

    // If Custom STT dictation is active, stop & drain trailing audio first so
    // the final committed words are included in this message instead of orphaned.
    if (this.beforeUserSubmitHook) {
      await this.beforeUserSubmitHook();
    }

    const text = userTa.value.trim();
    if (!text) return;

    const queuesOn = useUIStore.getState().messageQueuesEnabled;

    if (this.isBusy()) {
      if (!queuesOn) {
        // Message queues disabled: do not queue or clear the user's draft while busy
        return;
      }

      userTa.value = '';
      this.savedDraft = '';
      this.syncUserTextareaHeight(userTa);
      this.syncCanSendAttr(userTa);

      this.queuedMessages.push({
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        createdAt: Date.now(),
      });
      this.renderBar();
      logger.debug(`Queued user message while system busy (queue length: ${this.queuedMessages.length})`);
      return;
    }

    // Clear user composer immediately so the user can keep typing their next message
    userTa.value = '';
    this.savedDraft = '';
    this.syncUserTextareaHeight(userTa);
    this.syncCanSendAttr(userTa);

    // Ensure MCP System Instructions are synced before first user message
    await systemInstructionsService.syncIfNeeded();

    const sent = await this.enqueueTransportSend(text, { isSystem: false });
    if (!sent) {
      // Restore draft if submission failed
      userTa.value = userTa.value ? `${text}\n${userTa.value}` : text;
      this.savedDraft = userTa.value;
      this.syncUserTextareaHeight(userTa);
      this.syncCanSendAttr(userTa);
    }
  }

  private async sendViaNativeTransport(text: string, opts: { isSystem: boolean }): Promise<boolean> {
    const nativeTa = this.getNativeTextarea();
    if (!nativeTa) {
      logger.error('Native prompt textarea not found for transport send');
      return false;
    }

    // Wait briefly if AI Studio is still transitioning out of a previous generation
    const waitStart = Date.now();
    while (this.isModelGenerating() && Date.now() - waitStart < 5000) {
      await sleep(80);
    }
    if (this.isModelGenerating()) {
      logger.warn('Model still generating after timeout; aborting transport send');
      return false;
    }

    const restoreUserFocusIfStolen = (wasFocusedBeforeClick: boolean) => {
      if (!wasFocusedBeforeClick) return;
      const currentUserTa = this.getUserTextarea();
      if (!currentUserTa || !document.contains(currentUserTa)) return;
      // Only restore focus if something stole it away; never overwrite selectionStart/End
      // because the user may have kept typing during async awaits.
      if (document.activeElement !== currentUserTa) {
        try {
          currentUserTa.focus({ preventScroll: true });
        } catch {
          /* ignore focus restoration error */
        }
      }
    };

    this.isSending = true;
    this.syncRunButtonPresentation();
    try {
      setNativeTextareaValue(nativeTa, text);

      // Wait for Angular to enable the Run button (`aria-disabled !== "true"`)
      const btnStart = Date.now();
      let runBtn = this.getRunButton();
      while (Date.now() - btnStart < 2000) {
        runBtn = this.getRunButton();
        if (runBtn && !runBtn.disabled && runBtn.getAttribute('aria-disabled') !== 'true') {
          break;
        }
        await sleep(30);
      }

      if (!runBtn || runBtn.disabled || runBtn.getAttribute('aria-disabled') === 'true') {
        logger.error('Run button did not become enabled after setting native textarea value');
        setNativeTextareaValue(nativeTa, '');
        return false;
      }

      const focusedBeforeClick = Boolean(this.getUserTextarea() && document.activeElement === this.getUserTextarea());
      this.isInternalSubmitClick = true;
      try {
        runBtn.click();
      } finally {
        this.isInternalSubmitClick = false;
      }
      // Immediately reclaim focus in the same tick if runBtn.click() shifted focus
      restoreUserFocusIfStolen(focusedBeforeClick);

      logger.debug(`Submitted ${opts.isSystem ? 'system tool-result' : 'user'} message (${text.length} chars)`);

      // Give Angular a moment to clear native textarea & transition Run -> Stop
      await sleep(220);
      restoreUserFocusIfStolen(focusedBeforeClick);

      // Emit event so orchestrator knows a turn was just submitted
      window.dispatchEvent(new CustomEvent('mcp:prompt-submitted', { detail: { isSystem: opts.isSystem } }));

      return true;
    } catch (error) {
      logger.error('Error during native transport send:', error);
      return false;
    } finally {
      this.isSending = false;
      this.syncRunButtonPresentation();
    }
  }

  private renderBar(): void {
    if (!this.barShadow) return;

    const queuesOn = useUIStore.getState().messageQueuesEnabled;
    const hasQueue = queuesOn && this.queuedMessages.length > 0;

    if (!hasQueue) {
      this.barShadow.innerHTML = '';
      return;
    }

    const dark = isDarkModeActive();
    const bg = dark ? '#25262a' : '#f4f6f9';
    const border = dark ? '#3c3f46' : '#dfe3ea';
    const textPrimary = dark ? '#e8eaed' : '#1f2328';
    const accent = dark ? '#8ab4f8' : '#1a73e8';
    const danger = dark ? '#f28b82' : '#d93025';
    const btnBg = dark ? '#32353b' : '#ffffff';
    const btnHover = dark ? '#3e424a' : '#e8eef7';

    const root = document.createElement('div');
    root.className = 'bar-stack';

    const style = document.createElement('style');
    style.textContent = `
      :host { display: block; font-family: Inter, 'Google Sans', Roboto, sans-serif; }
      .bar-stack {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-bottom: 8px;
      }
      .bar-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 6px 10px;
        border-radius: 10px;
        background: ${bg};
        border: 1px solid ${border};
        color: ${textPrimary};
        font-size: 12px;
        line-height: 1.35;
      }
      .bar-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }
      .badge {
        font-size: 10px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        padding: 2px 6px;
        border-radius: 999px;
        background: ${dark ? 'rgba(138, 180, 248, 0.16)' : 'rgba(26, 115, 232, 0.12)'};
        color: ${accent};
        flex-shrink: 0;
      }
      .preview {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: ${textPrimary};
        flex: 1;
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      button {
        font-family: inherit;
        font-size: 11px;
        font-weight: 500;
        padding: 3px 8px;
        border-radius: 6px;
        border: 1px solid ${border};
        background: ${btnBg};
        color: ${textPrimary};
        cursor: pointer;
        transition: background 0.15s ease;
      }
      button:hover { background: ${btnHover}; }
      button.danger { color: ${danger}; }
    `;

    for (const item of this.queuedMessages) {
      const row = document.createElement('div');
      row.className = 'bar-row';

      const left = document.createElement('div');
      left.className = 'bar-left';

      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'Queued';
      left.appendChild(badge);

      const preview = document.createElement('span');
      preview.className = 'preview';
      preview.textContent = item.text.replace(/\s+/g, ' ');
      preview.title = item.text;
      left.appendChild(preview);

      const actions = document.createElement('div');
      actions.className = 'actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.textContent = 'Edit';
      editBtn.onclick = () => {
        this.queuedMessages = this.queuedMessages.filter(m => m.id !== item.id);
        this.renderBar();
        const ta = this.getUserTextarea();
        if (ta) {
          ta.value = ta.value ? `${item.text}\n${ta.value}` : item.text;
          this.savedDraft = ta.value;
          this.syncUserTextareaHeight(ta);
          this.syncCanSendAttr(ta);
          ta.focus();
        }
      };

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'danger';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.onclick = () => {
        this.queuedMessages = this.queuedMessages.filter(m => m.id !== item.id);
        this.renderBar();
      };

      actions.appendChild(editBtn);
      actions.appendChild(cancelBtn);
      row.appendChild(left);
      row.appendChild(actions);
      root.appendChild(row);
    }

    this.barShadow.innerHTML = '';
    this.barShadow.appendChild(style);
    this.barShadow.appendChild(root);
  }
}

export const composerBridge = ComposerBridge.getInstance();
