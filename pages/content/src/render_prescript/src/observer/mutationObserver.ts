import { CONFIG } from '../core/config';
import { renderFunctionCall, processedElements } from '../renderer/index';
import { monitorNode, releaseRemovedBlocks } from './streamObserver';
import { createLogger } from '@extension/shared/lib/logger';

let functionCallObserver: MutationObserver | null = null;

const logger = createLogger('MutationObserver');

/**
 * Process all function calls in the document
 */
export const processFunctionCalls = (): number => {
  const processedCount = checkForUnprocessedFunctionCalls();
  return processedCount;
};

// element -> textContent at which renderFunctionCall last declined it (not a tool call).
const nonToolText = new WeakMap<Element, string>();

/**
 * Check for unprocessed function calls in the document
 */
export const checkForUnprocessedFunctionCalls = (): number => {
  let processedCount = 0;
  releaseRemovedBlocks();

  // If the host re-renders a code block (replacing its element), the old card is left with no source;
  // the new node gets its own card below, so drop cards whose source is gone. Multi-call cards use `${blockId}-s${i}`.
  document.querySelectorAll<HTMLElement>('.function-block[data-block-id^="block-"]').forEach(card => {
    // Fast path: the card's own source is still attached. Only fall back to the document-wide
    // query (O(DOM) per card) when it isn't, e.g. the site replaced it with a same-id node.
    if (card._mcpSource?.isConnected) return;
    const sourceId = card.getAttribute('data-block-id')!.replace(/-s\d+$/, '');
    if (!document.querySelector(`[data-block-id="${sourceId}"]:not(.function-block)`)) card.remove();
  });

  // Get all pre/code elements in the document that might contain function calls
  const getTargetElements = (): HTMLElement[] => {
    const elements: HTMLElement[] = [];
    for (const selector of CONFIG.targetSelectors) {
      const found = document.querySelectorAll<HTMLElement>(selector);
      elements.push(...Array.from(found));
    }
    return elements;
  };

  // Process each target element
  const elements = getTargetElements();
  for (const element of elements) {
    if (!processedElements.has(element) && !element.closest('.function-block')) {
      // Ordinary code blocks never enter processedElements; skip re-parsing them until their text changes.
      const text = element.textContent ?? '';
      if (nonToolText.get(element) === text) continue;

      const result = renderFunctionCall(element as HTMLPreElement);
      const blockId = element.getAttribute('data-block-id'); // assigned by renderFunctionCall
      if (result && blockId) {
        processedCount++;
        monitorNode(element, blockId);
      } else if (!processedElements.has(element)) {
        nonToolText.set(element, text);
      }
    }
  }

  return processedCount;
};

// XML or (lenient, possibly partial/streaming) JSON function-call text. textContent is read once by
// the caller; the regex avoids trim() copying large subtrees' text.
const hasCallPattern = (text: string, allowArray = false): boolean =>
  text.includes('<function_calls>') ||
  text.includes('<invoke') ||
  (text.includes('"type"') && (text.includes('function_call') || text.includes('parameter'))) ||
  (text.length < 50 && (allowArray ? /^\s*[{[]/ : /^\s*\{/).test(text));

/**
 * Start direct monitoring of content for function calls
 */
export const startDirectMonitoring = (): void => {
  if (!CONFIG.enableDirectMonitoring) return;

  stopDirectMonitoring();

  // Process any existing function calls
  processFunctionCalls();

  // Create a mutation observer to watch for changes to the DOM
  functionCallObserver = new MutationObserver(mutations => {
    const targetSel = CONFIG.targetSelectors;
    const targetSelJoined = targetSel.join(',');
    const streamSel = CONFIG.streamingContainerSelectors;
    const streamSelJoined = streamSel.join(',');
    let shouldProcess = false;
    let potentialFunctionCall = false;

    for (const mutation of mutations) {
      // Per-block observers own already-monitored subtrees; the doc observer only needs
      // to detect *new* blocks. Skip mutations inside a monitored node or rendered block
      // so streaming chunks don't trigger a full-document rescan (O(n²) with chat length).
      const t: Node = mutation.target;
      const el = t.nodeType === Node.ELEMENT_NODE ? (t as Element) : t.parentElement;
      if (el && (el.closest('[data-monitored-node]') || el.closest('.function-block'))) continue;

      // Check if any added nodes might contain function calls
      if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
        for (const node of Array.from(mutation.addedNodes)) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const element = node as Element;
            if (element.classList.contains('function-block')) continue; // our own card

            // Cheapest checks first; querySelector stops at the first match (querySelectorAll walked all).
            if (
              targetSel.some(sel => element.matches(sel)) ||
              element.querySelector(targetSelJoined) ||
              streamSel.some(sel => element.matches(sel)) ||
              element.querySelector(streamSelJoined) ||
              hasCallPattern(element.textContent || '')
            ) {
              potentialFunctionCall = true;
              shouldProcess = true;
              break;
            }
          } else if (node.nodeType === Node.TEXT_NODE && hasCallPattern(node.textContent || '')) {
            potentialFunctionCall = true;
            shouldProcess = true;
            break;
          }
        }
      } else if (mutation.type === 'characterData' && hasCallPattern(mutation.target.textContent || '', true)) {
        potentialFunctionCall = true;
        shouldProcess = true;
      }

      if (shouldProcess) break;
    }

    if (shouldProcess) {
      if (potentialFunctionCall && CONFIG.debug) {
        logger.debug('Potential function call detected, processing DOM changes');
      }
      // MutationObserver callbacks run before the next paint: rendering here (not after a
      // debounce) swaps raw call text for the card before it is ever painted. Already-rendered
      // blocks are skipped above, so this only scans until a new block gets its card.
      checkForUnprocessedFunctionCalls();
    }
  });

  // Configure the observer to watch for changes to the document
  functionCallObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true, // Also watch for text content changes
  });

  if (CONFIG.debug) logger.debug('Direct monitoring started for function calls');
};

/**
 * Stop direct monitoring of content for function calls
 */
export const stopDirectMonitoring = (): void => {
  // Disconnect the main mutation observer
  if (functionCallObserver) {
    functionCallObserver.disconnect();
    functionCallObserver = null;
  }

  if (CONFIG.debug) logger.debug('Direct monitoring stopped for function calls');
};

/**
 * Initialize the observer for function calls
 */
export const initializeObserver = (): void => {
  if (CONFIG.enableDirectMonitoring) {
    startDirectMonitoring();
  }
};
