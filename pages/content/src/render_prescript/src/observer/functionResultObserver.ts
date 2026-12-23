import { AISTUDIO } from '../../../aistudio/dom';
import { renderFunctionResult, processedResultElements } from '../renderer/functionResult';

// Only in user messages: a reply can quote a result.
const RESULT_SELECTOR = AISTUDIO.userTextChunk.sel;

/** Render every tool result on the page that is not rendered yet. */
export const processFunctionResults = (): void => {
  for (const element of document.querySelectorAll<HTMLElement>(RESULT_SELECTOR)) {
    if (!processedResultElements.has(element)) renderFunctionResult(element);
  }
};

/** Render the tool results on the page and those that are added later. Call once. */
export const startFunctionResultMonitoring = (): void => {
  processFunctionResults();

  // Runs before the next paint, so the raw text is never shown.
  new MutationObserver(mutations => {
    const isMessageAdded = mutations.some(mutation =>
      Array.from(mutation.addedNodes).some(
        node =>
          node.nodeType === Node.ELEMENT_NODE &&
          ((node as Element).matches(RESULT_SELECTOR) || (node as Element).querySelector(RESULT_SELECTOR)),
      ),
    );
    if (isMessageAdded) processFunctionResults();
  }).observe(document.body, { childList: true, subtree: true });
};
