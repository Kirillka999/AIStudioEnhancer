import { styles } from './renderer/styles';
import { processFunctionCalls, startDirectMonitoring, startFunctionResultMonitoring } from './observer/index';
import {
  setCardExecutionState,
  setCardExecutionResult,
  setCardInterrupted,
  type RenderedFunctionCallMeta,
} from './renderer/index';
import { startThemeMonitoring } from './utils/themeDetector';

/** Inject the card styles, render what is already on the page and keep watching it. Call once. */
export const initialize = (): void => {
  const styleElement = document.createElement('style');
  styleElement.textContent = styles;
  document.head.appendChild(styleElement);

  startDirectMonitoring();
  startThemeMonitoring();
  startFunctionResultMonitoring();
};

export { processFunctionCalls, setCardExecutionState, setCardExecutionResult, setCardInterrupted };
export type { RenderedFunctionCallMeta };
