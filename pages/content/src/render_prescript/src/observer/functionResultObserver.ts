import { CONFIG } from '../core/config';
import { renderFunctionResult, processedResultElements } from '../renderer/functionResult';
import { createLogger } from '@extension/shared/lib/logger';

// State for processing and observers

const logger = createLogger('FunctionResultObserver');

let functionResultObserver: MutationObserver | null = null;

/** Render every tool result on the page that is not rendered yet. */
export const processFunctionResults = (): void => {
  for (const element of document.querySelectorAll<HTMLElement>(CONFIG.functionResultSelector)) {
    if (!processedResultElements.has(element)) renderFunctionResult(element);
  }
};

/**
 * Start direct monitoring of content for function results
 */
export const startFunctionResultMonitoring = (): void => {
  if (functionResultObserver) {
    stopFunctionResultMonitoring();
  }

  if (CONFIG.debug) {
    logger.debug('Starting function result monitoring');
  }

  // Initial processing
  processFunctionResults();

  // Create a new mutation observer
  functionResultObserver = new MutationObserver(mutations => {
    let shouldProcess = false;
    let potentialFunctionResult = false;

    // Check if any mutation might contain a function result
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        for (const node of Array.from(mutation.addedNodes)) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const element = node as Element;

            // Short-circuit; querySelector stops at the first match and textContent is read once.
            const matchesOrContains = (selector: string): boolean => {
              try {
                return element.matches(selector) || element.querySelector(selector) !== null;
              } catch {
                return false;
              }
            };
            const text = element.textContent || '';
            if (
              matchesOrContains(CONFIG.functionResultSelector) ||
              text.includes('<function_result') ||
              text.includes('</function_result>')
            ) {
              potentialFunctionResult = true;
              shouldProcess = true;
              break;
            }
          } else if (node.nodeType === Node.TEXT_NODE) {
            // Also check text nodes for function result patterns
            const textContent = node.textContent || '';
            if (textContent.includes('<function_result') || textContent.includes('</function_result>')) {
              potentialFunctionResult = true;
              shouldProcess = true;
              break;
            }
          }
        }
      } else if (mutation.type === 'characterData') {
        // Check if the characterData mutation might be adding function result content
        const textContent = mutation.target.textContent || '';
        if (textContent.includes('<function_result') || textContent.includes('</function_result>')) {
          potentialFunctionResult = true;
          shouldProcess = true;
        }
      }

      if (shouldProcess) break;
    }

    if (shouldProcess) {
      if (potentialFunctionResult && CONFIG.debug) {
        logger.debug('Potential function result detected, processing DOM changes');
      }
      // Runs before the next paint, so the raw text is never shown.
      processFunctionResults();
    }
  });

  // Configure the observer to watch for changes to the document
  functionResultObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  if (CONFIG.debug) {
    logger.debug('Function result monitoring started');
  }
};

/**
 * Stop direct monitoring of content for function results
 */
const stopFunctionResultMonitoring = (): void => {
  if (functionResultObserver) {
    functionResultObserver.disconnect();
    functionResultObserver = null;

    if (CONFIG.debug) {
      logger.debug('Function result monitoring stopped');
    }
  }
};
