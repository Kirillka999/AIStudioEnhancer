/**
 * "Block winter effects" toggle: keeps AI Studio's seasonal ice and snow overlays off the prompt box.
 *
 * A CSS rule is enough: it also covers overlays that AI Studio adds later, is undone by switching the
 * toggle off, and an overlay that is not displayed is off-screen for AI Studio's own IntersectionObserver.
 */
import { AISTUDIO } from '../aistudio/dom';
import { useUIStore } from '../stores/ui.store';

const STYLE_ID = 'ase-block-winter-effects';

class WinterEffectsService {
  public initialize(): void {
    this.apply(useUIStore.getState().blockWinterEffectsEnabled);
    useUIStore.subscribe(state => this.apply(state.blockWinterEffectsEnabled));
  }

  private apply(enabled: boolean): void {
    const existing = document.getElementById(STYLE_ID);
    if (!enabled) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `${AISTUDIO.winterOverlays.sel} { display: none !important; }`;
    document.head.appendChild(style);
  }
}

export const winterEffectsService = new WinterEffectsService();
