import { isDarkTheme } from '../../../aistudio/dom';

/** Give a card the colors of AI Studio's current theme. */
export function applyThemeClass(element: HTMLElement): void {
  const dark = isDarkTheme();
  element.classList.toggle('theme-dark', dark);
  element.classList.toggle('theme-light', !dark);
}

let observer: MutationObserver | null = null;

/** Recolor all cards when the user switches AI Studio's theme. */
export function startThemeMonitoring(): void {
  if (observer || !document.body) return;
  let wasDark = isDarkTheme();
  const update = () => {
    const dark = isDarkTheme();
    if (dark === wasDark) return;
    wasDark = dark;
    document.querySelectorAll<HTMLElement>('.function-block').forEach(applyThemeClass);
  };
  observer = new MutationObserver(update);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
}
