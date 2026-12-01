/**
 * QuoteSelectionService
 *
 * When `useUIStore.quoteSelectionEnabled` is on, shows a native Google AI Studio-styled
 * floating "Quote" button whenever the user selects text inside any chat message
 * (user prompt or model response).
 *
 * Clicking "Quote" attaches the selected excerpt as a native AI Studio `text/plain` file
 * via `promptAttachmentsBridge.attachTextFile(...)` (using AI Studio's own [msFileCopyPaste]
 * pipeline), so it appears as a genuine `<ms-prompt-media>` card with token count, preview,
 * Inline media, Remove, and full compatibility with Message Queuing.
 */

import { createLogger } from '@extension/shared/lib/logger';
import { useUIStore } from '../stores/ui.store';
import { promptAttachmentsBridge } from './prompt-attachments-bridge';
import { composerBridge } from './composer-bridge';

const logger = createLogger('QuoteSelectionService');

const HOST_ID = 'ase-quote-btn-host';
const DISALLOWED_ANCESTOR_SELECTOR = [
  'ms-prompt-box',
  'ms-right-side-panel',
  'mat-dialog-container',
  '#aistudio-enhancer-run-settings',
  '#aistudio-enhancer-modal-root',
  `#${HOST_ID}`,
  '.actions-container',
  '.turn-footer',
  'button',
  'textarea',
  'input',
].join(', ');

type QuoteRole = 'User' | 'Model' | 'Model Thought' | null;

interface ActiveQuoteCandidate {
  text: string;
  role: QuoteRole;
}

function isDarkModeActive(): boolean {
  if (document.documentElement.classList.contains('dark-theme') || document.body.classList.contains('dark-theme')) {
    return true;
  }
  const bg = window.getComputedStyle(document.body).backgroundColor;
  const match = bg.match(/\d+/g);
  if (match && match.length >= 3) {
    const [r, g, b] = match.map(Number);
    if ((0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.45) return true;
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

function nodeToElement(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function detectTurnRole(turnEl: HTMLElement | null): QuoteRole {
  if (!turnEl) return null;
  if (turnEl.classList.contains('thought-activity-host')) return 'Model Thought';
  if (turnEl.querySelector('[data-turn-role="User"]')) return 'User';
  if (turnEl.querySelector('[data-turn-role="Model"]')) return 'Model';
  return null;
}

function buildQuoteFileName(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const preview = compact.length > 34 ? `${compact.slice(0, 34).trimEnd()}…` : compact;
  return `Quote: "${preview}"`;
}

function buildQuoteFileContent(text: string, role: QuoteRole): string {
  const header = role ? `[Quoted from ${role}]:` : '[Quoted Context]:';
  const quotedBody = text
    .split('\n')
    .map(line => `> ${line}`)
    .join('\n');
  return `${header}\n${quotedBody}`;
}

export class QuoteSelectionService {
  private static instance: QuoteSelectionService | null = null;

  private isInitialized = false;
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private button: HTMLButtonElement | null = null;

  private isPointerDown = false;
  private evalTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCandidate: ActiveQuoteCandidate | null = null;
  private lastThemeDark: boolean | null = null;

  private unsubscribeStore: (() => void) | null = null;
  private onSelectionChangeBound: (() => void) | null = null;
  private onMouseDownBound: ((e: MouseEvent) => void) | null = null;
  private onMouseUpBound: ((e: MouseEvent) => void) | null = null;
  private onKeyDownBound: ((e: KeyboardEvent) => void) | null = null;
  private onScrollBound: (() => void) | null = null;
  private onResizeBound: (() => void) | null = null;
  private onBlurBound: (() => void) | null = null;

  static getInstance(): QuoteSelectionService {
    if (!QuoteSelectionService.instance) {
      QuoteSelectionService.instance = new QuoteSelectionService();
    }
    return QuoteSelectionService.instance;
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    this.onSelectionChangeBound = () => {
      if (this.isPointerDown) return;
      this.scheduleEvaluate(40);
    };

    this.onMouseDownBound = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && this.host && (target === this.host || this.host.contains(target))) {
        return;
      }
      if (e.button === 0) {
        this.isPointerDown = true;
        this.hideButton();
      }
    };

    this.onMouseUpBound = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && this.host && (target === this.host || this.host.contains(target))) {
        return;
      }
      if (this.isPointerDown) {
        this.isPointerDown = false;
        this.scheduleEvaluate(10);
      }
    };

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.hideButton();
      }
    };

    this.onScrollBound = () => {
      if (this.activeCandidate) {
        this.hideButton();
      }
    };

    this.onResizeBound = () => {
      if (this.activeCandidate) {
        this.hideButton();
      }
    };

    this.onBlurBound = () => {
      this.isPointerDown = false;
      this.hideButton();
    };

    document.addEventListener('selectionchange', this.onSelectionChangeBound);
    document.addEventListener('mousedown', this.onMouseDownBound, true);
    window.addEventListener('mouseup', this.onMouseUpBound, true);
    document.addEventListener('keydown', this.onKeyDownBound, true);
    window.addEventListener('scroll', this.onScrollBound, true);
    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('blur', this.onBlurBound);

    this.unsubscribeStore = useUIStore.subscribe((state, prevState) => {
      if (state.quoteSelectionEnabled !== prevState.quoteSelectionEnabled && !state.quoteSelectionEnabled) {
        this.hideButton();
      }
    });

    logger.debug('QuoteSelectionService initialized');
  }

  public cleanup(): void {
    if (this.evalTimer) {
      clearTimeout(this.evalTimer);
      this.evalTimer = null;
    }
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;

    if (this.onSelectionChangeBound) {
      document.removeEventListener('selectionchange', this.onSelectionChangeBound);
      this.onSelectionChangeBound = null;
    }
    if (this.onMouseDownBound) {
      document.removeEventListener('mousedown', this.onMouseDownBound, true);
      this.onMouseDownBound = null;
    }
    if (this.onMouseUpBound) {
      window.removeEventListener('mouseup', this.onMouseUpBound, true);
      this.onMouseUpBound = null;
    }
    if (this.onKeyDownBound) {
      document.removeEventListener('keydown', this.onKeyDownBound, true);
      this.onKeyDownBound = null;
    }
    if (this.onScrollBound) {
      window.removeEventListener('scroll', this.onScrollBound, true);
      this.onScrollBound = null;
    }
    if (this.onResizeBound) {
      window.removeEventListener('resize', this.onResizeBound);
      this.onResizeBound = null;
    }
    if (this.onBlurBound) {
      window.removeEventListener('blur', this.onBlurBound);
      this.onBlurBound = null;
    }

    this.host?.remove();
    this.host = null;
    this.shadow = null;
    this.button = null;
    this.activeCandidate = null;
    this.isPointerDown = false;
    this.isInitialized = false;
  }

  public isVisible(): boolean {
    return Boolean(this.host && this.host.style.display !== 'none' && this.activeCandidate);
  }

  private scheduleEvaluate(delayMs: number): void {
    if (this.evalTimer) clearTimeout(this.evalTimer);
    this.evalTimer = setTimeout(() => {
      this.evalTimer = null;
      this.evaluateSelection();
    }, delayMs);
  }

  private evaluateSelection(): void {
    if (!useUIStore.getState().quoteSelectionEnabled) {
      this.hideButton();
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      this.hideButton();
      return;
    }

    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      (activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT' ||
        activeEl.isContentEditable)
    ) {
      this.hideButton();
      return;
    }

    const text = selection.toString().trim();
    if (!text) {
      this.hideButton();
      return;
    }

    const anchorEl = nodeToElement(selection.anchorNode);
    const focusEl = nodeToElement(selection.focusNode);
    if (!anchorEl && !focusEl) {
      this.hideButton();
      return;
    }

    if (
      anchorEl?.closest(DISALLOWED_ANCESTOR_SELECTOR) ||
      focusEl?.closest(DISALLOWED_ANCESTOR_SELECTOR)
    ) {
      this.hideButton();
      return;
    }

    const anchorTurn = anchorEl?.closest<HTMLElement>('ms-chat-turn') ?? null;
    const focusTurn = focusEl?.closest<HTMLElement>('ms-chat-turn') ?? null;
    const turnEl = anchorTurn || focusTurn;
    if (!turnEl) {
      this.hideButton();
      return;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      this.hideButton();
      return;
    }

    // If selection spans both User & Model turns, omit a single-side role label
    const anchorRole = detectTurnRole(anchorTurn);
    const focusRole = detectTurnRole(focusTurn);
    const role: QuoteRole =
      anchorTurn && focusTurn && anchorTurn !== focusTurn
        ? anchorRole === focusRole
          ? anchorRole
          : null
        : detectTurnRole(turnEl);

    this.activeCandidate = { text, role };
    this.showButtonAt(rect);
  }

  private ensureButtonMounted(): void {
    const dark = isDarkModeActive();
    if (this.host && document.contains(this.host) && this.shadow && this.button) {
      if (this.lastThemeDark === dark) return;
    }

    if (!this.host || !document.contains(this.host)) {
      document.getElementById(HOST_ID)?.remove();
      const host = document.createElement('div');
      host.id = HOST_ID;
      host.style.position = 'fixed';
      host.style.zIndex = '2147483000';
      host.style.display = 'none';
      host.style.pointerEvents = 'auto';
      host.style.transform = 'translateX(-50%)';
      document.body.appendChild(host);
      this.host = host;
      this.shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    }

    if (!this.shadow) return;
    this.lastThemeDark = dark;

    const bg = dark
      ? 'var(--color-v3-button-container, #2e2e2e)'
      : 'var(--color-v3-button-container, #ffffff)';
    const bgHover = dark
      ? 'var(--color-v3-button-container-high, #3e3e3e)'
      : 'var(--color-v3-button-container-high, #f0f0f0)';
    const border = dark
      ? 'var(--color-v3-outline, #3d3d3d)'
      : 'var(--color-v3-outline, rgba(28, 28, 28, 0.14))';
    const text = dark
      ? 'var(--color-v3-text, #ececec)'
      : 'var(--color-v3-text, #1c1c1c)';
    const shadowVal = dark
      ? '0 4px 14px rgba(0, 0, 0, 0.45), 0 1px 3px rgba(0, 0, 0, 0.3)'
      : '0 4px 14px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.08)';

    this.shadow.innerHTML = '';

    const style = document.createElement('style');
    style.textContent = `
      :host {
        font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      @keyframes ase-quote-pop {
        from { opacity: 0; transform: translateY(3px) scale(0.97); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .ase-quote-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px 0 10px;
        border-radius: 10px;
        border: 1px solid ${border};
        background: ${bg};
        color: ${text};
        font-family: inherit;
        font-size: 12.5px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        user-select: none;
        box-shadow: ${shadowVal};
        animation: ase-quote-pop 110ms ease-out;
        transition: background-color 140ms ease, border-color 140ms ease;
      }
      .ase-quote-btn:hover,
      .ase-quote-btn:focus-visible {
        background: ${bgHover};
        outline: none;
      }
      .ase-quote-btn svg {
        width: 14px;
        height: 14px;
        flex-shrink: 0;
        opacity: 0.9;
      }
    `;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ase-quote-btn';
    btn.setAttribute('aria-label', 'Quote selected text');
    btn.title = 'Attach selected text as quote';

    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const p1 = document.createElementNS(NS, 'path');
    p1.setAttribute(
      'd',
      'M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z',
    );
    const p2 = document.createElementNS(NS, 'path');
    p2.setAttribute(
      'd',
      'M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z',
    );
    svg.appendChild(p1);
    svg.appendChild(p2);

    const label = document.createElement('span');
    label.textContent = 'Quote';

    btn.appendChild(svg);
    btn.appendChild(label);

    btn.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleQuoteClick();
    });

    this.shadow.appendChild(style);
    this.shadow.appendChild(btn);
    this.button = btn;
  }

  private showButtonAt(rect: DOMRect): void {
    this.ensureButtonMounted();
    if (!this.host) return;

    const btnH = 32;
    const btnW = 90;
    const gap = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let top = rect.bottom + gap;
    if (top + btnH > vh - gap) {
      top = Math.max(gap, rect.top - btnH - gap);
    }
    if (top + btnH > vh - gap) {
      top = vh - btnH - gap;
    }
    if (top < gap) top = gap;

    let left = rect.left + rect.width / 2;
    left = Math.max(btnW / 2 + gap, Math.min(left, vw - btnW / 2 - gap));

    this.host.style.top = `${Math.round(top)}px`;
    this.host.style.left = `${Math.round(left)}px`;
    this.host.style.display = 'block';
  }

  private hideButton(): void {
    this.activeCandidate = null;
    if (this.host && this.host.style.display !== 'none') {
      this.host.style.display = 'none';
    }
  }

  private async handleQuoteClick(): Promise<void> {
    const candidate = this.activeCandidate;
    this.hideButton();
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      /* ignore */
    }

    if (!candidate || !candidate.text) return;

    const name = buildQuoteFileName(candidate.text);
    const content = buildQuoteFileContent(candidate.text, candidate.role);

    const ok = await promptAttachmentsBridge.attachTextFile({
      name,
      content,
      mimeType: 'text/plain',
    });

    if (ok) {
      composerBridge.focusUserComposerAtEnd();
    } else {
      logger.warn('Failed to attach quote as text file');
    }
  }
}

export const quoteSelectionService = QuoteSelectionService.getInstance();
