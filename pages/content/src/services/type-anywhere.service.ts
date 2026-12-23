/**
 * "Type anywhere" toggle: with no text field focused, typing or pasting goes to the prompt.
 *
 * The prompt is focused while the key's `keydown` is still being handled, so the browser itself then types
 * the character (or pastes) into it: dead keys, IME, undo and trusted clipboard access all just work.
 * A paste then behaves exactly as if the prompt had been focused all along: AI Studio's own paste handler
 * attaches files (and very long text), and ordinary text is inserted as is.
 */
import { AISTUDIO } from '../aistudio/dom';
import { useUIStore } from '../stores/ui.store';
import { composerBridge } from './composer-bridge';

const NON_TEXT_INPUT_TYPES = /^(?:button|checkbox|color|file|image|radio|range|reset|submit)$/;
/** Elements that take text, or that use letter keys to pick an option. */
const KEY_CONSUMERS = 'textarea, select, [role="menu"], [role="listbox"], [role="combobox"], [role="textbox"]';
const OPEN_POPUPS = `${AISTUDIO.openPopup.sel}, #aistudio-enhancer-modal-root .ase-modal-backdrop`;

type KeyInfo = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'getModifierState'>;

/** Whether a key press types a character or pastes (not other shortcuts, Space, Enter, arrows...). */
export function isTextKey(e: KeyInfo): boolean {
  const isAltGraph = e.getModifierState('AltGraph');
  if (!isAltGraph && !e.altKey) {
    if (e.key === 'Insert' && e.shiftKey && !e.ctrlKey && !e.metaKey) return true;
    // On a non-Latin layout Ctrl+V reports that layout's letter, so go by the physical key there.
    const isV = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === 'v' : e.code === 'KeyV';
    if (isV && e.ctrlKey !== e.metaKey) return true;
  }
  if (e.metaKey || ((e.ctrlKey || e.altKey) && !isAltGraph)) return false;
  // `Dead` and `Process` start an accented letter or an IME composition. Space keeps scrolling the page.
  if (e.key === 'Dead' || e.key === 'Process') return true;
  return Array.from(e.key).length === 1 && e.key !== ' ';
}

function getFocusedElement(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function usesKeys(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName === 'INPUT') return !NON_TEXT_INPUT_TYPES.test((el as HTMLInputElement).type);
  return (el as HTMLElement).isContentEditable || el.closest(KEY_CONSUMERS) !== null;
}

const isPopupOpen = (): boolean =>
  Array.from(document.querySelectorAll(OPEN_POPUPS)).some(el => el.getClientRects().length > 0);

class TypeAnywhereService {
  private unsubscribeStore: (() => void) | null = null;
  private isListening = false;

  public initialize(): void {
    if (this.unsubscribeStore) return;
    this.setListening(useUIStore.getState().typeAnywhereEnabled);
    this.unsubscribeStore = useUIStore.subscribe(state => this.setListening(state.typeAnywhereEnabled));
  }

  public cleanup(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.setListening(false);
  }

  private setListening(on: boolean): void {
    if (on === this.isListening) return;
    this.isListening = on;
    if (on) {
      // Last in the bubble phase: the page's own shortcuts come first.
      window.addEventListener('keydown', this.onKeyDown);
    } else {
      window.removeEventListener('keydown', this.onKeyDown);
    }
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.isComposing) return;
    if (!isTextKey(e) || usesKeys(getFocusedElement()) || isPopupOpen()) return;

    const prompt = composerBridge.getUserTextarea();
    if (!prompt?.isConnected || prompt.disabled) return;
    // Text left selected in the prompt must not be replaced by a key pressed elsewhere.
    if (prompt.selectionStart !== prompt.selectionEnd) {
      prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    }
    prompt.focus();
  };
}

export const typeAnywhereService = new TypeAnywhereService();
