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
import {
  promptAttachmentsBridge,
  type AttachmentKind,
  type QueuedAttachmentSummary,
} from './prompt-attachments-bridge';
import { networkResponseStore } from './network-response-store';
import { useUIStore } from '../stores/ui.store';
import {
  AISTUDIO,
  getNativePromptTextarea,
  getPromptBoxContainer,
  getRunButton,
  getRunButtonHost,
  isGenerating,
  isRunButton,
  isDarkTheme,
  isRunButtonEnabled,
} from '../aistudio/dom';
import { chatNavigation } from '../aistudio/navigation';
import { health, htmlSnippet } from '../aistudio/health';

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
  attachments: QueuedAttachmentSummary[];
  attachmentStashId: string | null;
  createdAt: number;
}

/**
 * A problem that stalls the MCP tool loop (results not delivered, MCP not connected). Shown as a
 * row above the composer until the user retries or dismisses it; while it is shown, queued user
 * messages are held back so they never overtake the tool results Gemini is waiting for.
 */
export interface TurnIssue {
  label: string;
  message: string;
  retryLabel?: string;
  onRetry?: () => Promise<void> | void;
}

/** How long AI Studio may take to react to a click on Run before the send counts as failed. */
const SEND_ACCEPT_TIMEOUT_MS = 10_000;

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
  textarea.dispatchEvent(
    new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: value }),
  );
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
}

export class ComposerBridge {
  private static instance: ComposerBridge | null = null;

  private isInitialized = false;
  private userTextarea: HTMLTextAreaElement | null = null;
  private barHost: HTMLDivElement | null = null;
  private barShadow: ShadowRoot | null = null;

  private queuedMessages: QueuedUserMessage[] = [];
  private turnIssue: TurnIssue | null = null;
  private isToolsRunningFn: () => boolean = () => false;
  private cancelToolsFn: () => void = () => {};
  private beforeUserSubmitHook: (() => Promise<void>) | null = null;
  private isDictatingFn: () => boolean = () => false;
  private lastSttPartial = '';
  private unsubscribeUIStore: (() => void) | null = null;
  private unsubscribeAttachments: (() => void) | null = null;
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
  private unsubscribeNavigation: (() => void) | null = null;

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
    this.unsubscribeNavigation = chatNavigation.onChatChange(() => this.clearPendingForNavigation());

    promptAttachmentsBridge.initialize();
    this.unsubscribeAttachments = promptAttachmentsBridge.subscribe(() => {
      this.syncCanSendState();
    });

    this.injectStyles();
    this.mountIfPossible();
    this.setupGlobalInterceptors();
    this.setupObservers();

    this.unsubscribeUIStore = useUIStore.subscribe((state, prevState) => {
      if (state.messageQueuesEnabled !== prevState.messageQueuesEnabled) {
        if (!state.messageQueuesEnabled && this.queuedMessages.length > 0) {
          // Restore queued messages (both text and attachments) back to the user's draft so nothing is lost
          const restoredItems = [...this.queuedMessages];
          this.queuedMessages = [];
          const restoredText = restoredItems
            .map(m => m.text)
            .filter(Boolean)
            .join('\n');
          const ta = this.getUserTextarea();
          if (ta && restoredText) {
            ta.value = ta.value ? `${restoredText}\n${ta.value}` : restoredText;
            this.savedDraft = ta.value;
            this.syncUserTextareaHeight(ta);
            this.syncCanSendAttr(ta);
          }
          for (const m of restoredItems) {
            if (m.attachmentStashId) {
              void promptAttachmentsBridge.restoreStash(m.attachmentStashId, { mode: 'merge' });
            }
          }
          this.renderBar();
        }
        this.syncRunButtonPresentation();
      }
    });

    logger.debug('ComposerBridge initialized');
  }

  public cleanup(): void {
    this.unsubscribeAttachments?.();
    this.unsubscribeAttachments = null;
    promptAttachmentsBridge.cleanup();
    this.unsubscribeUIStore?.();
    this.unsubscribeUIStore = null;
    this.domObserver?.disconnect();
    this.unsubscribeNavigation?.();
    this.unsubscribeNavigation = null;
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

    document.querySelectorAll(`${AISTUDIO.runButtonHost.sel}.${RUN_HOST_HIDDEN_CLASS}`).forEach(el => {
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
    return getNativePromptTextarea(`[${USER_TEXTAREA_ATTR}]`);
  }

  public getUserTextarea(): HTMLTextAreaElement | null {
    if (this.userTextarea && document.contains(this.userTextarea)) {
      return this.userTextarea;
    }
    return document.querySelector<HTMLTextAreaElement>(`textarea[${USER_TEXTAREA_ATTR}="true"]`);
  }

  public getRunButton(): HTMLButtonElement | null {
    return getRunButton();
  }

  /**
   * Locale-independent check for whether Google AI Studio is currently generating a model response.
   * When generating, `ms-run-button` replaces `.run-button-label` with a `progress_activity` icon + Stop label.
   */
  public isModelGenerating(): boolean {
    return isGenerating();
  }

  /** True from the start of a send until the prompt box is given back to the user. */
  public isSendingMessage(): boolean {
    return this.isSending;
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
    const runHost = getRunButtonHost();
    if (!runHost || !runHost.parentElement) return;

    const queuesOn = useUIStore.getState().messageQueuesEnabled;
    const modelGenerating = this.isModelGenerating();
    const toolsBusy = this.isToolsRunningFn() || this.isSending;
    const userTa = this.getUserTextarea();
    const attState = promptAttachmentsBridge.getCachedState();
    const hasUserText = Boolean(userTa && userTa.value.trim().length > 0);
    const hasUserContent = hasUserText || attState.count > 0 || this.isDictatingFn();
    const canQueueSubmit = hasUserContent && !attState.hasPreparing;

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
      if (canQueueSubmit) {
        if (btn.hasAttribute('aria-disabled')) btn.removeAttribute('aria-disabled');
        if (btn.classList.contains('ase-run-override-btn--muted')) {
          btn.classList.remove('ase-run-override-btn--muted');
        }
        if (btn.title) btn.title = '';
      } else {
        if (btn.getAttribute('aria-disabled') !== 'true') btn.setAttribute('aria-disabled', 'true');
        if (!btn.classList.contains('ase-run-override-btn--muted')) {
          btn.classList.add('ase-run-override-btn--muted');
        }
        const nextTitle = attState.hasPreparing ? 'Waiting for attachments to finish preparing...' : '';
        if (btn.title !== nextTitle) btn.title = nextTitle;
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
   * transport channel without touching the user's draft textarea, attachments, or losing their focus/cursor.
   */
  public sendSystemMessage(text: string): Promise<boolean> {
    if (!text.trim()) return Promise.resolve(false);
    const isSameChat = chatNavigation.trackCurrentChat();
    this.sendChain = this.sendChain
      .catch(() => false)
      .then(() => this.sendViaNativeTransport(text, { isSystem: true, attachmentStashId: null, isSameChat }));
    return this.sendChain;
  }

  public showTurnIssue(issue: TurnIssue): void {
    this.turnIssue = issue;
    this.renderBar();
  }

  public clearTurnIssue(): void {
    if (!this.turnIssue) return;
    this.turnIssue = null;
    this.renderBar();
  }

  public hasTurnIssue(): boolean {
    return this.turnIssue !== null;
  }

  public getTurnIssue(): TurnIssue | null {
    return this.turnIssue;
  }

  /**
   * Flush the next queued user message (text and/or attachments) once Gemini and all MCP tools are idle.
   */
  public async flushQueueIfIdle(): Promise<boolean> {
    if (!useUIStore.getState().messageQueuesEnabled) return false;
    if (this.queuedMessages.length === 0) return false;
    if (this.isBusy()) return false;
    if (this.turnIssue) return false; // tool results must reach Gemini before queued user messages

    const next = this.queuedMessages.shift();
    if (!next) return false;
    this.renderBar();

    logger.debug(`Flushing queued user message (${next.text.length} chars, ${next.attachments.length} attachment(s))`);
    const isSameChat = chatNavigation.trackCurrentChat();
    await systemInstructionsService.syncIfNeeded();
    if (!isSameChat()) return false; // the queue belonged to the chat the user has left

    const sent = await this.enqueueTransportSend(next.text, {
      isSystem: false,
      attachmentStashId: next.attachmentStashId,
    });
    if (!sent && isSameChat()) {
      // Restore to front of queue if transport failed (stash was kept intact via keepStash: true)
      this.queuedMessages.unshift(next);
      this.renderBar();
    }
    return sent;
  }

  private enqueueTransportSend(
    text: string,
    opts: { isSystem: boolean; attachmentStashId?: string | null },
  ): Promise<boolean> {
    const isSameChat = chatNavigation.trackCurrentChat();
    this.sendChain = this.sendChain
      .catch(() => false)
      .then(() => this.sendViaNativeTransport(text, { ...opts, isSameChat }));
    return this.sendChain;
  }

  private injectStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      ${AISTUDIO.promptBoxContainer.sel} .text-wrapper {
        position: relative !important;
      }

      ${AISTUDIO.nativePromptTextarea.sel}.${NATIVE_HIDDEN_CLASS} {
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

      ${AISTUDIO.promptBoxContainer.sel}[${CAN_SEND_ATTR}="true"] ${AISTUDIO.runButton.sel}[aria-disabled="true"] {
        pointer-events: auto !important;
        cursor: pointer !important;
        opacity: 1 !important;
        background-color: var(--ms-composer-send-bg, var(--color-v3-button-container, light-dark(#fff, #323232))) !important;
        border-color: var(--ms-composer-send-border, var(--color-v3-outline, light-dark(rgba(28, 28, 28, 0.17), #333))) !important;
        color: var(--ms-composer-send-fg, var(--color-v3-text-on-button, var(--color-v3-text, light-dark(#1c1c1c, #fcfcfc)))) !important;
      }

      ${AISTUDIO.promptBoxContainer.sel}[${CAN_SEND_ATTR}="true"] ${AISTUDIO.runButton.sel}[aria-disabled="true"]:hover,
      ${AISTUDIO.promptBoxContainer.sel}[${CAN_SEND_ATTR}="true"] ${AISTUDIO.runButton.sel}[aria-disabled="true"]:focus-visible {
        background-color: var(--ms-composer-send-bg-hover, var(--color-v3-button-container-high, light-dark(#eaeaea, #424242))) !important;
      }

      ${AISTUDIO.promptBoxContainer.sel}[${CAN_SEND_ATTR}="true"] ${AISTUDIO.runButton.sel}[aria-disabled="true"]:active {
        background-color: var(--ms-composer-send-bg-active, var(--ms-composer-send-bg, var(--color-v3-button-container-accent, light-dark(#dbeafe, #393f51)))) !important;
      }

      ${AISTUDIO.runButtonHost.sel}.${RUN_HOST_HIDDEN_CLASS} {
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

  /** A different chat was opened: queued messages and stashed attachments belong to the old one. */
  private clearPendingForNavigation(): void {
    if (this.queuedMessages.length > 0) {
      this.queuedMessages = [];
      this.renderBar();
    }
    void promptAttachmentsBridge.clearAllStashes();
    this.savedDraft = '';
  }

  private setupObservers(): void {
    this.domObserver = new MutationObserver(() => {
      if (this.observerThrottleTimer) return;
      this.observerThrottleTimer = setTimeout(() => {
        this.observerThrottleTimer = null;
        chatNavigation.check();
        this.mountIfPossible();
        this.pullUnexpectedNativeText();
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
      this.pullUnexpectedNativeText();
      this.syncRunButtonPresentation();
    }, 500);
  }

  /**
   * If AI Studio programmatically populates the hidden native textarea while we are NOT sending
   * (for example when the user clicks "Inline media" on a pasted-text attachment chip or clicks
   * a zero-state suggestion card), move that text seamlessly into the isolated user composer.
   */
  private pullUnexpectedNativeText(): void {
    if (this.isSending) return;
    const nativeTa = this.getNativeTextarea();
    const userTa = this.getUserTextarea();
    if (!nativeTa || !userTa || !nativeTa.value) return;

    const incoming = nativeTa.value;
    setNativeTextareaValue(nativeTa, '');
    userTa.value = userTa.value ? `${userTa.value}\n\n${incoming}` : incoming;
    this.savedDraft = userTa.value;
    this.syncUserTextareaHeight(userTa);
    this.syncCanSendAttr(userTa);
  }

  private setupGlobalInterceptors(): void {
    this.captureClickHandler = (e: MouseEvent) => {
      if (this.isInternalSubmitClick) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const runBtn = isRunButton(target);
      if (!runBtn) return;

      // Never intercept Stop button clicks while Gemini is generating!
      if (this.isModelGenerating()) {
        return;
      }

      const userTa = this.getUserTextarea();
      const attState = promptAttachmentsBridge.getCachedState();
      const hasUserText = Boolean(userTa && userTa.value.trim().length > 0);
      const hasUserAttachments = attState.count > 0;

      if (hasUserText || hasUserAttachments || this.isDictatingFn()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!attState.hasPreparing) {
          void this.handleUserSubmit();
        }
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
      if (target.matches?.(`${AISTUDIO.nativePromptTextarea.sel}:not([${USER_TEXTAREA_ATTR}])`)) {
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
    const promptBox = getPromptBoxContainer(nativeTa);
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

      // Let paste events bubble up to AI Studio's [msFileCopyPaste] on `.prompt-box-container`
      // so files, images, large pasted text (>25k chars -> Paste file attachment), Figma clipboard,
      // Google Docs/Drive URLs, and YouTube URLs are all handled natively. For regular short text,
      // [msFileCopyPaste] is a no-op and the browser pastes directly into `userTa`.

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
      // Prevent clicks inside the queue bar from bubbling to Angular's `.prompt-box-container` click-to-focus handler
      host.addEventListener('click', (e: Event) => e.stopPropagation());
      host.addEventListener('mousedown', (e: Event) => e.stopPropagation());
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
    const promptBox = getPromptBoxContainer(ta);
    if (promptBox) {
      const attState = promptAttachmentsBridge.getCachedState();
      const hasContent = ta.value.trim().length > 0 || attState.count > 0 || this.isDictatingFn();
      const canSend = hasContent && !attState.hasPreparing;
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

    const attState = await promptAttachmentsBridge.refreshState();
    const text = userTa.value.trim();
    const hasAttachments = attState.count > 0;
    if (!text && !hasAttachments) return;
    if (attState.hasPreparing) {
      logger.debug('Attachments are still preparing; deferring submit until ready');
      this.syncCanSendAttr(userTa);
      return;
    }

    const queuesOn = useUIStore.getState().messageQueuesEnabled;

    if (this.isBusy()) {
      if (!queuesOn) {
        // Message queues disabled: do not queue or clear the user's draft while busy
        return;
      }

      let attachmentStashId: string | null = null;
      let queuedAttachments: QueuedAttachmentSummary[] = [];

      if (hasAttachments) {
        const detached = await promptAttachmentsBridge.detachCurrent();
        if (!detached.ok) {
          logger.warn('Could not detach prompt attachments while queueing; keeping draft intact');
          return;
        }
        attachmentStashId = detached.stashId;
        queuedAttachments = detached.items;
      }

      userTa.value = '';
      this.savedDraft = '';
      this.syncUserTextareaHeight(userTa);
      this.syncCanSendAttr(userTa);

      this.queuedMessages.push({
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        attachments: queuedAttachments,
        attachmentStashId,
        createdAt: Date.now(),
      });
      this.renderBar();
      logger.debug(
        `Queued user message while system busy (queue length: ${this.queuedMessages.length}, attachments: ${queuedAttachments.length})`,
      );
      return;
    }

    // Immediate send: detach current attachments (when bridge is ready) so the prompt box
    // clears immediately and stays isolated while systemInstructionsService / transport run.
    let immediateStashId: string | null = null;
    if (hasAttachments && attState.ready) {
      const detached = await promptAttachmentsBridge.detachCurrent();
      if (detached.ok) {
        immediateStashId = detached.stashId;
      }
    }

    // Clear user composer immediately so the user can keep typing their next message
    userTa.value = '';
    this.savedDraft = '';
    this.syncUserTextareaHeight(userTa);
    this.syncCanSendAttr(userTa);

    // Ensure MCP System Instructions are synced before first user message
    await systemInstructionsService.syncIfNeeded();

    const sent = await this.enqueueTransportSend(text, {
      isSystem: false,
      attachmentStashId: immediateStashId,
    });
    if (!sent) {
      // Restore both draft text and any stashed attachments if submission failed
      if (text) {
        userTa.value = userTa.value ? `${text}\n${userTa.value}` : text;
        this.savedDraft = userTa.value;
        this.syncUserTextareaHeight(userTa);
      }
      if (immediateStashId) {
        await promptAttachmentsBridge.restoreStash(immediateStashId, { mode: 'merge' });
      }
      this.syncCanSendAttr(userTa);
    }
  }

  private isNativePromptEmpty(): boolean {
    // Look the textarea up again: AI Studio may have replaced it while opening the chat.
    return this.getNativeTextarea()?.value === '' && promptAttachmentsBridge.getCachedState().count === 0;
  }

  private async emptyNativePrompt(withAttachments: boolean): Promise<void> {
    const nativeTa = this.getNativeTextarea();
    if (nativeTa?.value) setNativeTextareaValue(nativeTa, '');
    if (withAttachments) await promptAttachmentsBridge.clearCurrent();
  }

  /**
   * After the click, wait for proof that AI Studio took the message: its request was sent, it shows the
   * generating state, or it emptied the prompt box. A click alone proves nothing.
   */
  private waitUntilAccepted(submittedAt: number): Promise<boolean> {
    const isAccepted = () =>
      networkResponseStore.hasRequestStartedSince(submittedAt) ||
      this.isModelGenerating() ||
      this.isNativePromptEmpty();

    return new Promise(resolve => {
      const deadline = submittedAt + SEND_ACCEPT_TIMEOUT_MS;
      const check = () => {
        const accepted = isAccepted();
        if (!accepted && Date.now() < deadline) return;
        clearInterval(timer);
        unsubscribe();
        resolve(accepted);
      };
      const timer = setInterval(check, 25);
      const unsubscribe = networkResponseStore.onRequestChange(check); // not throttled in background tabs
    });
  }

  private async sendViaNativeTransport(
    text: string,
    opts: { isSystem: boolean; attachmentStashId?: string | null; isSameChat: () => boolean },
  ): Promise<boolean> {
    const nativeTa = this.getNativeTextarea();
    if (!nativeTa) {
      logger.error('Native prompt textarea not found for transport send');
      health.report('tool-results-delivery', 'fail', 'Send aborted: the native prompt textarea was not found');
      return false;
    }

    // Wait briefly if AI Studio is still transitioning out of a previous generation
    const waitStart = Date.now();
    while (this.isModelGenerating() && Date.now() - waitStart < 5000) {
      await sleep(80);
    }
    if (this.isModelGenerating()) {
      logger.warn('Model still generating after timeout; aborting transport send');
      health.report(
        'tool-results-delivery',
        'fail',
        'Send aborted: AI Studio still looked busy after 5s (see run-button-state)',
        htmlSnippet(getRunButtonHost()),
      );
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

    const messageStashId = opts.attachmentStashId ?? null;
    let draftStashId: string | null = null;
    let loadedMessageAttachments = false;

    this.isSending = true;
    this.syncRunButtonPresentation();
    try {
      // Isolate any draft attachments currently sitting in AI Studio's prompt box so neither
      // `<function_result>` system turns nor flushed queued messages swallow the user's draft.
      const preState = await promptAttachmentsBridge.refreshState();
      if (preState.ready && preState.count > 0) {
        const stashedDraft = await promptAttachmentsBridge.detachCurrent();
        if (stashedDraft.ok && stashedDraft.stashId) {
          draftStashId = stashedDraft.stashId;
        }
      }

      if (messageStashId) {
        const ok = await promptAttachmentsBridge.restoreStash(messageStashId, {
          mode: 'replace',
          keepStash: true,
        });
        if (!ok) {
          logger.error(`Failed to restore stashed attachments (${messageStashId}) for send`);
          return false;
        }
        loadedMessageAttachments = true;
      }

      setNativeTextareaValue(nativeTa, text);

      // Wait for Angular to enable the Run button (`aria-disabled !== "true"`)
      const btnStart = Date.now();
      let runBtn = this.getRunButton();
      while (Date.now() - btnStart < 2500) {
        runBtn = this.getRunButton();
        if (runBtn && isRunButtonEnabled(runBtn)) {
          break;
        }
        await sleep(30);
      }

      if (!runBtn || !isRunButtonEnabled(runBtn)) {
        logger.error('Run button did not become enabled after setting native transport payload');
        health.report(
          'tool-results-delivery',
          'fail',
          'Send aborted: the Run button stayed disabled after the text was put into the prompt textarea',
          htmlSnippet(getRunButtonHost()),
        );
        setNativeTextareaValue(nativeTa, '');
        if (loadedMessageAttachments) {
          await promptAttachmentsBridge.clearCurrent();
        }
        return false;
      }

      if (!opts.isSameChat()) {
        logger.debug('The chat was switched before the message was sent; dropping it');
        const currentTa = this.getNativeTextarea();
        if (currentTa?.value === text) await this.emptyNativePrompt(loadedMessageAttachments);
        return false;
      }

      const focusedBeforeClick = Boolean(this.getUserTextarea() && document.activeElement === this.getUserTextarea());
      const submittedAt = Date.now();
      this.isInternalSubmitClick = true;
      try {
        runBtn.click();
      } finally {
        this.isInternalSubmitClick = false;
      }
      // Immediately reclaim focus in the same tick if runBtn.click() shifted focus
      restoreUserFocusIfStolen(focusedBeforeClick);

      logger.debug(
        `Submitted ${opts.isSystem ? 'system tool-result' : 'user'} message (${text.length} chars${messageStashId ? ', with attachments' : ''})`,
      );

      const accepted = await this.waitUntilAccepted(submittedAt);
      // In another chat neither its empty prompt box nor its replies say anything about this message.
      if (!opts.isSameChat()) return true;
      if (!accepted) {
        logger.error('AI Studio did not take the message after the Run button was clicked');
        health.report(
          'tool-results-delivery',
          'fail',
          `Send failed: ${SEND_ACCEPT_TIMEOUT_MS / 1000}s after clicking Run, AI Studio had neither sent a request nor emptied the prompt box`,
          htmlSnippet(getRunButtonHost()),
        );
        await this.emptyNativePrompt(loadedMessageAttachments);
        return false;
      }

      // Tell the orchestrator at once: the reply may already be on its way.
      window.dispatchEvent(
        new CustomEvent('mcp:prompt-submitted', { detail: { isSystem: opts.isSystem, submittedAt } }),
      );
      health.report('tool-results-delivery', 'ok', 'Last send succeeded');

      // Give the prompt box back only once AI Studio has emptied it: anything restored earlier would be wiped.
      const clearDeadline = Date.now() + 2000;
      while (!this.isNativePromptEmpty() && Date.now() < clearDeadline) await sleep(25);
      if (!this.isNativePromptEmpty()) await this.emptyNativePrompt(loadedMessageAttachments);
      restoreUserFocusIfStolen(focusedBeforeClick);

      if (messageStashId) {
        void promptAttachmentsBridge.discardStash(messageStashId);
      }

      return true;
    } catch (error) {
      logger.error('Error during native transport send:', error);
      health.report(
        'tool-results-delivery',
        'fail',
        `Send threw: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    } finally {
      // Always restore the user's draft attachments (merging with anything newly added)
      if (draftStashId) {
        await promptAttachmentsBridge.restoreStash(draftStashId, { mode: 'merge' });
      }
      this.isSending = false;
      this.syncCanSendState();
    }
  }

  private createAttachmentIconSvg(kind: AttachmentKind, isPastedText?: boolean): SVGSVGElement {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const add = (tag: string, attrs: Record<string, string>) => {
      const el = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      svg.appendChild(el);
    };

    if (kind === 'IMAGE') {
      add('rect', { x: '3', y: '3', width: '18', height: '18', rx: '2', ry: '2' });
      add('circle', { cx: '8.5', cy: '8.5', r: '1.5' });
      add('polyline', { points: '21 15 16 10 5 21' });
    } else if (kind === 'VIDEO' || kind === 'YOUTUBE') {
      add('rect', { x: '2', y: '4', width: '20', height: '16', rx: '2', ry: '2' });
      add('polygon', { points: '10 9 15 12 10 15 10 9', fill: 'currentColor', stroke: 'none' });
    } else if (kind === 'AUDIO') {
      add('path', { d: 'M9 18V5l12-2v13' });
      add('circle', { cx: '6', cy: '18', r: '3' });
      add('circle', { cx: '18', cy: '16', r: '3' });
    } else if (isPastedText) {
      add('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' });
      add('polyline', { points: '14 2 14 8 20 8' });
      add('line', { x1: '8', y1: '13', x2: '16', y2: '13' });
      add('line', { x1: '8', y1: '17', x2: '13', y2: '17' });
    } else {
      add('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' });
      add('polyline', { points: '14 2 14 8 20 8' });
    }

    return svg;
  }

  private renderBar(): void {
    if (!this.barShadow) return;

    const queuesOn = useUIStore.getState().messageQueuesEnabled;
    const hasQueue = queuesOn && this.queuedMessages.length > 0;
    const issue = this.turnIssue;

    if (!hasQueue && !issue) {
      this.barShadow.innerHTML = '';
      return;
    }

    const dark = isDarkTheme();
    const rowBg = dark ? 'var(--color-v3-surface-container, #1f1f1f)' : 'var(--v4-bg-subtle, #f2f2f2)';
    const rowBorder = dark ? 'var(--color-v3-outline, #333333)' : 'var(--color-v3-outline-var, rgba(28, 28, 28, 0.08))';
    const textPrimary = dark ? 'var(--color-v3-text, #d4d4d4)' : 'var(--color-v3-text, #1c1c1c)';
    const textMuted = dark ? 'var(--color-v3-text-var, #8c8c8c)' : 'var(--color-v3-text-var, rgba(28, 28, 28, 0.68))';
    const tagBg = dark ? 'var(--color-v3-surface-container-highest, #2a2a2a)' : 'rgba(28, 28, 28, 0.06)';
    const danger = 'var(--color-v3-accent-3, #d73a49)';
    const btnHover = dark
      ? 'var(--color-v3-button-container, #323232)'
      : 'var(--color-v3-button-container-high, #eaeaea)';
    const chipBg = dark
      ? 'var(--color-v3-surface-container-high, #252525)'
      : 'var(--color-v3-surface-container, #ffffff)';
    const chipBorder = dark
      ? 'var(--color-v3-outline-var, #2e2e2e)'
      : 'var(--color-v3-outline-var, rgba(28, 28, 28, 0.08))';
    const chipThumbBg = dark
      ? 'var(--color-v3-surface-container-highest, #2f2f2f)'
      : 'var(--color-v3-surface-container-highest, #f0f0f0)';

    const root = document.createElement('div');
    root.className = 'bar-stack';

    const style = document.createElement('style');
    style.textContent = `
      :host {
        display: block;
        font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      .bar-stack {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-bottom: 10px;
      }
      .bar-row {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 7px 8px 7px 10px;
        border-radius: 10px;
        background: ${rowBg};
        border: 1px solid ${rowBorder};
        color: ${textPrimary};
        font-size: 13px;
        line-height: 18px;
        box-sizing: border-box;
      }
      .bar-main {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 24px;
      }
      .bar-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.01em;
        padding: 2px 7px 2px 5px;
        border-radius: 6px;
        background: ${tagBg};
        color: ${textMuted};
        flex-shrink: 0;
        user-select: none;
      }
      .badge svg {
        width: 12px;
        height: 12px;
        opacity: 0.85;
        flex-shrink: 0;
      }
      .preview {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: ${textPrimary};
        font-size: 13px;
        flex: 1;
      }
      .preview.muted {
        color: ${textMuted};
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
      }
      button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        font-family: inherit;
        font-size: 12px;
        font-weight: 500;
        height: 24px;
        padding: 0 8px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: transparent;
        color: ${textMuted};
        cursor: pointer;
        transition: background-color 150ms ease, color 150ms ease;
      }
      button:hover,
      button:focus-visible {
        background: ${btnHover};
        color: ${textPrimary};
        outline: none;
      }
      button.danger:hover,
      button.danger:focus-visible {
        color: ${danger};
      }
      .bar-row.issue {
        border-color: ${danger};
      }
      .badge.issue {
        color: ${danger};
      }
      .att-strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .att-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: 220px;
        height: 28px;
        padding: 3px 8px 3px 4px;
        border-radius: 8px;
        background: ${chipBg};
        border: 1px solid ${chipBorder};
        color: ${textPrimary};
        font-size: 12px;
        line-height: 1;
        box-sizing: border-box;
      }
      .att-chip.has-error {
        border-color: ${danger};
      }
      .att-thumb {
        width: 20px;
        height: 20px;
        border-radius: 5px;
        background: ${chipThumbBg};
        color: ${textMuted};
        display: inline-flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        flex-shrink: 0;
      }
      .att-thumb.youtube {
        color: ${danger};
      }
      .att-thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .att-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
        flex: 1;
      }
      .att-meta {
        font-size: 11px;
        color: ${textMuted};
        flex-shrink: 0;
      }
    `;

    if (issue) {
      const row = document.createElement('div');
      row.className = 'bar-row issue';
      const main = document.createElement('div');
      main.className = 'bar-main';
      const left = document.createElement('div');
      left.className = 'bar-left';
      const badge = document.createElement('span');
      badge.className = 'badge issue';
      badge.textContent = issue.label;
      const preview = document.createElement('span');
      preview.className = 'preview';
      preview.textContent = issue.message;
      preview.title = issue.message;
      left.appendChild(badge);
      left.appendChild(preview);

      const actions = document.createElement('div');
      actions.className = 'actions';
      if (issue.onRetry) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.textContent = issue.retryLabel ?? 'Retry';
        retryBtn.onclick = () => {
          if (this.turnIssue !== issue) return;
          this.turnIssue = null;
          this.renderBar();
          void Promise.resolve(issue.onRetry?.()).catch(err => logger.error('Turn issue retry failed:', err));
        };
        actions.appendChild(retryBtn);
      }
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'danger';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.onclick = () => {
        if (this.turnIssue !== issue) return;
        this.turnIssue = null;
        this.renderBar();
        void this.flushQueueIfIdle();
      };
      actions.appendChild(dismissBtn);

      main.appendChild(left);
      main.appendChild(actions);
      row.appendChild(main);
      root.appendChild(row);
    }

    for (const item of hasQueue ? this.queuedMessages : []) {
      const row = document.createElement('div');
      row.className = 'bar-row';

      const main = document.createElement('div');
      main.className = 'bar-main';

      const left = document.createElement('div');
      left.className = 'bar-left';

      const badge = document.createElement('span');
      badge.className = 'badge';
      const clockIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      clockIcon.setAttribute('viewBox', '0 0 24 24');
      clockIcon.setAttribute('fill', 'none');
      clockIcon.setAttribute('stroke', 'currentColor');
      clockIcon.setAttribute('stroke-width', '2');
      clockIcon.setAttribute('stroke-linecap', 'round');
      clockIcon.setAttribute('stroke-linejoin', 'round');
      clockIcon.setAttribute('aria-hidden', 'true');
      const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      circle.setAttribute('cx', '12');
      circle.setAttribute('cy', '12');
      circle.setAttribute('r', '9');
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      poly.setAttribute('points', '12 7 12 12 15 14');
      clockIcon.appendChild(circle);
      clockIcon.appendChild(poly);
      badge.appendChild(clockIcon);
      const badgeLabel = document.createElement('span');
      badgeLabel.textContent = 'Queued';
      badge.appendChild(badgeLabel);
      left.appendChild(badge);

      const preview = document.createElement('span');
      preview.className = 'preview';
      if (item.text) {
        preview.textContent = item.text.replace(/\s+/g, ' ');
        preview.title = item.text;
      } else {
        preview.classList.add('muted');
        const count = item.attachments.length;
        preview.textContent = count === 1 ? '1 attachment' : `${count} attachments`;
      }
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
          if (item.text) {
            ta.value = ta.value ? `${item.text}\n${ta.value}` : item.text;
            this.savedDraft = ta.value;
            this.syncUserTextareaHeight(ta);
          }
          this.syncCanSendAttr(ta);
          ta.focus();
        }

        if (item.attachmentStashId) {
          void promptAttachmentsBridge.restoreStash(item.attachmentStashId, { mode: 'merge' }).then(() => {
            this.syncCanSendState();
          });
        }
      };

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'danger';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.onclick = () => {
        this.queuedMessages = this.queuedMessages.filter(m => m.id !== item.id);
        this.renderBar();
        if (item.attachmentStashId) {
          void promptAttachmentsBridge.discardStash(item.attachmentStashId);
        }
      };

      actions.appendChild(editBtn);
      actions.appendChild(cancelBtn);
      main.appendChild(left);
      main.appendChild(actions);
      row.appendChild(main);

      if (item.attachments.length > 0) {
        const strip = document.createElement('div');
        strip.className = 'att-strip';

        for (const att of item.attachments) {
          const chip = document.createElement('div');
          chip.className = att.hasError ? 'att-chip has-error' : 'att-chip';
          const tooltipParts = [att.name];
          if (att.duration) tooltipParts.push(att.duration);
          if (att.tokenText) tooltipParts.push(att.tokenText);
          else if (typeof att.tokenCount === 'number' && att.tokenCount > 0) {
            tooltipParts.push(`${att.tokenCount} tokens`);
          }
          if (att.errorMessage) tooltipParts.push(att.errorMessage);
          chip.title = tooltipParts.join(' · ');

          const thumb = document.createElement('span');
          thumb.className = att.kind === 'YOUTUBE' ? 'att-thumb youtube' : 'att-thumb';
          if (att.thumbnailUrl) {
            const img = document.createElement('img');
            img.src = att.thumbnailUrl;
            img.alt = att.name;
            img.onerror = () => {
              thumb.innerHTML = '';
              thumb.appendChild(this.createAttachmentIconSvg(att.kind, att.isPastedText));
            };
            thumb.appendChild(img);
          } else {
            thumb.appendChild(this.createAttachmentIconSvg(att.kind, att.isPastedText));
          }
          chip.appendChild(thumb);

          const nameEl = document.createElement('span');
          nameEl.className = 'att-name';
          nameEl.textContent = att.name;
          chip.appendChild(nameEl);

          if (att.duration) {
            const metaEl = document.createElement('span');
            metaEl.className = 'att-meta';
            metaEl.textContent = att.duration;
            chip.appendChild(metaEl);
          }

          strip.appendChild(chip);
        }

        row.appendChild(strip);
      }

      root.appendChild(row);
    }

    this.barShadow.innerHTML = '';
    this.barShadow.appendChild(style);
    this.barShadow.appendChild(root);
  }
}

export const composerBridge = ComposerBridge.getInstance();
