/**
 * "Better message buttons" toggle: moves Delete from the ⋮ menu of a message into the row of buttons under it.
 *
 * Our button clicks AI Studio's own menu item, so AI Studio itself does the deleting. It asks for no
 * confirmation, so our button has to be pressed twice.
 */
import { AISTUDIO, findDeleteMenuItem, getTurnOptions } from '../aistudio/dom';
import { health, htmlSnippet } from '../aistudio/health';
import { useUIStore } from '../stores/ui.store';

export const DELETE_BUTTON_CLASS = 'ase-delete-message-btn';
const CONFIRM_CLASS = 'ase-delete-message-btn--confirm';
const DELETING_CLASS = 'ase-deleting-message';
const STYLE_ID = 'ase-better-message-buttons';
const CONFIRM_MS = 3000;
const MENU_TIMEOUT_MS = 1000;

const CSS = `
  ${AISTUDIO.deleteMenuItem.sel} { display: none !important; }
  /* The menu opens for a moment while our button deletes a message. It is a popover, so hide it, not its parent. */
  html.${DELETING_CLASS} .cdk-overlay-container > * { opacity: 0 !important; }
  .${DELETE_BUTTON_CLASS}.${CONFIRM_CLASS} {
    color: var(--color-error, light-dark(#ba1a1a, #ffb4ab)) !important;
    background-color: light-dark(rgba(186, 26, 26, 0.12), rgba(255, 180, 171, 0.16)) !important;
  }
`;

/** Resolves with the first truthy result, checked once per frame, or null after the timeout. */
async function waitFor<T>(find: () => T, timeoutMs: number): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const found = find();
    if (found || Date.now() > end) return found || null;
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
}

class MessageButtonsService {
  private enabled = false;
  private updateScheduled = false;
  /** AI Studio creates the buttons of a message anew, e.g. when it scrolls into view or a reply is generated. */
  private readonly observer = new MutationObserver(() => {
    if (this.updateScheduled) return;
    this.updateScheduled = true;
    requestAnimationFrame(() => {
      this.updateScheduled = false;
      if (this.enabled) this.updateButtons();
    });
  });

  public initialize(): void {
    this.apply(useUIStore.getState().betterMessageButtonsEnabled);
    useUIStore.subscribe(state => this.apply(state.betterMessageButtonsEnabled));
  }

  private apply(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.observer.disconnect();
      document.getElementById(STYLE_ID)?.remove();
      this.getButtons().forEach(btn => btn.remove());
      return;
    }
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
    this.observer.observe(document.body, { childList: true, subtree: true });
    this.updateButtons();
  }

  private getButtons = () => document.querySelectorAll<HTMLElement>(`.${DELETE_BUTTON_CLASS}`);

  /** Leaves exactly one button before every ⋮. */
  private updateButtons(): void {
    const missing = new Set<Element | null>(getTurnOptions());
    // AI Studio may remove its own buttons from a row and leave ours behind.
    for (const btn of this.getButtons()) if (!missing.delete(btn.nextElementSibling)) btn.remove();
    for (const options of missing) options?.before(this.createButton(options));
  }

  private createButton(options: Element): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ms-button-borderless ms-button-icon ${DELETE_BUTTON_CLASS}`;
    btn.setAttribute('ms-button', '');
    // AI Studio's styles for this row only apply to elements with its generated `_ngcontent-…` attribute.
    for (const { name } of Array.from(options.attributes))
      if (name.startsWith('_ngcontent')) btn.setAttribute(name, '');
    const icon = document.createElement('span');
    icon.className = 'material-symbols-outlined notranslate ms-button-icon-symbol';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = AISTUDIO.deleteIcon.sel;
    btn.append(icon);

    let confirmTimer: ReturnType<typeof setTimeout> | undefined;
    const setConfirming = (confirming: boolean) => {
      clearTimeout(confirmTimer);
      confirmTimer = confirming ? setTimeout(() => setConfirming(false), CONFIRM_MS) : undefined;
      btn.classList.toggle(CONFIRM_CLASS, confirming);
      btn.title = confirming ? 'Click again to delete' : 'Delete';
      btn.setAttribute('aria-label', btn.title);
    };
    setConfirming(false);
    btn.addEventListener('click', () => {
      const confirmed = confirmTimer !== undefined;
      setConfirming(!confirmed);
      if (confirmed) void this.deleteMessage(btn.nextElementSibling);
    });
    return btn;
  }

  private async deleteMessage(options: Element | null): Promise<void> {
    document.documentElement.classList.add(DELETING_CLASS);
    try {
      options?.querySelector('button')?.click();
      const item = await waitFor(findDeleteMenuItem, MENU_TIMEOUT_MS);
      if (!item) {
        // Whatever did open becomes visible again below.
        health.report('message-buttons', 'fail', 'Delete was not found in the menu of a message', htmlSnippet(options));
        return;
      }
      item.click();
      await waitFor(() => !item.isConnected, MENU_TIMEOUT_MS);
      health.report('message-buttons', 'ok', 'Last deletion succeeded');
    } finally {
      document.documentElement.classList.remove(DELETING_CLASS);
    }
  }
}

export const messageButtonsService = new MessageButtonsService();
