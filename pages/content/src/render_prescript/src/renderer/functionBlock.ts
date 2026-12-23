import { addRawToggle, ensureCardStatusBadge } from './components';
import { applyThemeClass } from '../utils/themeDetector';
import { AISTUDIO, getCodeBlockText } from '../../../aistudio/dom';
import {
  detectFunctionCalls,
  extractJSONParameters,
  splitJSONFunctionSegments,
  analyzeJSONSegment,
} from '../parser/jsonFunctionParser';

export interface RenderedFunctionCallMeta {
  functionName: string;
  callId: string;
  params: Record<string, any>;
  rawContent: string;
}

declare global {
  interface HTMLElement {
    _mcpSource?: HTMLElement; // card -> the element it renders (orphan check in mutationObserver)
    _mcpCallMeta?: RenderedFunctionCallMeta;
  }
}

// Constants
const STREAMING_DEBOUNCE_MS = 16;

const streamingDebouncers = new Map<string, number>();
const activeTimeouts = new Map<string, number>();

// Common style configurations
const STREAMING_STYLES = {
  pre: {
    margin: '0',
    padding: '12px 14px',
    whiteSpace: 'pre-wrap',
    wordWrap: 'break-word',
    width: '100%',
    fontFamily: 'var(--font-mono)',
    fontSize: '13px',
    lineHeight: '1.5',
    transition: 'opacity 0.1s ease-out',
    transform: 'translateZ(0)',
    backfaceVisibility: 'hidden',
    perspective: '1000px',
    color: 'inherit',
    background: 'transparent',
    border: 'none',
    overflow: 'auto',
    maxHeight: '300px',
    scrollBehavior: 'smooth',
  },
  paramValue: {
    transition: 'all 0.15s cubic-bezier(0.4, 0, 0.2, 1)',
    transformOrigin: 'top left',
    willChange: 'auto',
    contain: 'layout style paint',
    minHeight: '1.2em',
    position: 'relative',
  },
  contentWrapper: {
    position: 'relative',
    overflow: 'hidden',
    minHeight: 'inherit',
  },
  paramsContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    width: '100%',
  },
} as const;

// Common DOM utilities
const DOMUtils = {
  applyStyles: (element: HTMLElement, styles: Record<string, any>): void => {
    Object.assign(element.style, styles);
  },

  createElement: <T extends HTMLElement>(
    tag: string,
    className?: string,
    attributes?: Record<string, string>,
    styles?: Record<string, any>,
  ): T => {
    const element = document.createElement(tag) as T;
    if (className) element.className = className;
    if (attributes) {
      Object.entries(attributes).forEach(([key, value]) => {
        element.setAttribute(key, value);
      });
    }
    if (styles) DOMUtils.applyStyles(element, styles);
    return element;
  },

  updateTextIfChanged: (element: HTMLElement, newText: string): boolean => {
    if (element.textContent !== newText) {
      element.textContent = newText;
      return true;
    }
    return false;
  },
};

// Performance utilities
const PerformanceUtils = {
  batchStreamingUpdate: (paramId: string, operation: () => void): void => {
    const existing = streamingDebouncers.get(paramId);
    if (existing) {
      clearTimeout(existing);
    }

    streamingDebouncers.set(
      paramId,
      window.setTimeout(() => {
        requestAnimationFrame(() => {
          operation();
          streamingDebouncers.delete(paramId);
        });
      }, STREAMING_DEBOUNCE_MS),
    );
  },

  cleanupTimeout: (key: string): void => {
    const timeoutId = activeTimeouts.get(key);
    if (timeoutId) {
      clearTimeout(timeoutId);
      activeTimeouts.delete(key);
    }
  },

  setManagedTimeout: (key: string, callback: () => void, delay: number): void => {
    PerformanceUtils.cleanupTimeout(key);
    const timeoutId = window.setTimeout(() => {
      callback();
      activeTimeouts.delete(key);
    }, delay);
    activeTimeouts.set(key, timeoutId);
  },
};

/** Keep the end of a value that is being typed out in view. */
const scrollToEnd = (paramValueElement: HTMLElement): void => {
  requestAnimationFrame(() => {
    for (const element of [paramValueElement, paramValueElement.querySelector('pre')]) {
      if (!element) continue;
      const target = element.scrollHeight - element.clientHeight;
      const distance = target - element.scrollTop;
      if (distance > 10) element.scrollTo({ top: target, behavior: 'smooth' });
      else if (distance > 0) element.scrollTop = target;
    }
  });
};

// State management for rendered elements
export const processedElements = new WeakSet<HTMLElement>();
export const renderedFunctionBlocks = new Map<string, HTMLDivElement>();

// Auto expand/collapse utilities
const AutoExpandUtils = {
  expandBlock: (blockDiv: HTMLDivElement): void => {
    if (blockDiv.classList.contains('expanded')) return;

    const expandButton = blockDiv.querySelector('.expand-button') as HTMLButtonElement;
    const expandableContent = blockDiv.querySelector('.expandable-content') as HTMLDivElement;

    if (!expandButton || !expandableContent) return;

    blockDiv.classList.add('expanded', 'auto-expanded');

    // Smooth expansion animation
    DOMUtils.applyStyles(expandableContent, {
      display: 'block',
      maxHeight: '0px',
      opacity: '0',
      paddingTop: '0',
      paddingBottom: '0',
    });

    const targetHeight = expandableContent.scrollHeight + 24;

    requestAnimationFrame(() => {
      DOMUtils.applyStyles(expandableContent, {
        maxHeight: targetHeight + 'px',
        opacity: '1',
        paddingTop: '12px',
        paddingBottom: '12px',
        transition: 'max-height 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.4s ease, padding 0.4s ease',
      });

      const expandIcon = expandButton.querySelector('svg path');
      if (expandIcon) {
        expandIcon.setAttribute('d', 'M16 14l-4-4-4 4');
      }
      expandButton.title = 'Collapse function details';
    });

    // Release the height clamp after the animation so content that streams in
    // afterwards is not clipped at the height measured at expand time.
    PerformanceUtils.setManagedTimeout(
      'expand-' + blockDiv.getAttribute('data-block-id'),
      () => {
        if (blockDiv.classList.contains('expanded')) {
          expandableContent.style.maxHeight = 'none';
        }
      },
      450,
    );
  },

  collapseBlock: (blockDiv: HTMLDivElement): void => {
    if (!blockDiv.classList.contains('expanded') || !blockDiv.classList.contains('auto-expanded')) return;

    const expandButton = blockDiv.querySelector('.expand-button') as HTMLButtonElement;
    const expandableContent = blockDiv.querySelector('.expandable-content') as HTMLDivElement;

    if (!expandButton || !expandableContent) return;

    blockDiv.classList.remove('expanded', 'auto-expanded');

    // Smooth collapse animation
    const currentHeight = expandableContent.scrollHeight;
    expandableContent.style.maxHeight = currentHeight + 'px';
    expandableContent.offsetHeight; // Force reflow

    requestAnimationFrame(() => {
      DOMUtils.applyStyles(expandableContent, {
        maxHeight: '0px',
        opacity: '0',
        paddingTop: '0',
        paddingBottom: '0',
        transition: 'max-height 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.4s ease, padding 0.4s ease',
      });

      const expandIcon = expandButton.querySelector('svg path');
      if (expandIcon) {
        expandIcon.setAttribute('d', 'M8 10l4 4 4-4');
      }
      expandButton.title = 'Expand function details';
    });

    // Hide after animation completes
    setTimeout(() => {
      if (!blockDiv.classList.contains('expanded')) {
        expandableContent.style.display = 'none';
      }
    }, 400);
  },

  scheduleAutoCollapse: (blockDiv: HTMLDivElement, delay: number = 2000): void => {
    const blockId = blockDiv.getAttribute('data-block-id');
    if (!blockId) return;

    const timeoutKey = `auto-collapse-${blockId}`;
    PerformanceUtils.cleanupTimeout(timeoutKey);

    PerformanceUtils.setManagedTimeout(
      timeoutKey,
      () => {
        // Only collapse if no streaming is active and block is auto-expanded
        const stillStreaming = blockDiv.querySelector('[data-streaming="true"]');
        if (!stillStreaming && blockDiv.classList.contains('auto-expanded')) {
          AutoExpandUtils.collapseBlock(blockDiv);
        }
      },
      delay,
    );
  },
};

// Function block element creation utilities
const BlockElementUtils = {
  createFunctionNameSection: (functionName: string, isComplete: boolean): HTMLDivElement => {
    const functionNameElement = DOMUtils.createElement<HTMLDivElement>('div', 'function-name');

    const leftSection = DOMUtils.createElement<HTMLDivElement>('div', 'function-name-left');

    // Create a container for function name and spinner (inline)
    const functionNameRow = DOMUtils.createElement<HTMLDivElement>('div', 'function-name-row');
    DOMUtils.applyStyles(functionNameRow, {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
    });

    const functionNameText = DOMUtils.createElement<HTMLSpanElement>('span', 'function-name-text');
    functionNameText.textContent = functionName;
    functionNameRow.appendChild(functionNameText);

    if (!isComplete) {
      const spinner = DOMUtils.createElement<HTMLDivElement>('div', 'spinner');
      functionNameRow.appendChild(spinner);
    }

    leftSection.appendChild(functionNameRow);

    const rightSection = DOMUtils.createElement<HTMLDivElement>('div', 'function-name-right');

    functionNameElement.appendChild(leftSection);
    functionNameElement.appendChild(rightSection);

    return functionNameElement;
  },

  createExpandButton: (): HTMLButtonElement => {
    const expandButton = DOMUtils.createElement<HTMLButtonElement>('button', 'expand-button');
    expandButton.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M8 10l4 4 4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;
    expandButton.title = 'Expand function details';
    return expandButton;
  },

  createExpandableContent: (): HTMLDivElement => {
    const expandableContent = DOMUtils.createElement<HTMLDivElement>('div', 'expandable-content');
    DOMUtils.applyStyles(expandableContent, {
      display: 'none',
      overflow: 'hidden',
      transition: 'max-height .25s cubic-bezier(0.4,0,0.2,1), opacity .25s ease, padding .25s ease',
      maxHeight: '0px',
      opacity: '0',
    });
    return expandableContent;
  },

  setupExpandCollapse: (
    blockDiv: HTMLDivElement,
    expandButton: HTMLButtonElement,
    expandableContent: HTMLDivElement,
  ): void => {
    const toggleExpandCollapse = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();

      const isCurrentlyExpanded = blockDiv.classList.contains('expanded');
      const expandIcon = expandButton.querySelector('svg path');

      if (isCurrentlyExpanded) {
        // Collapse
        blockDiv.classList.remove('expanded');

        // Get current computed height including padding
        const currentHeight = expandableContent.scrollHeight;
        expandableContent.style.maxHeight = currentHeight + 'px';
        expandableContent.offsetHeight; // Force reflow

        requestAnimationFrame(() => {
          DOMUtils.applyStyles(expandableContent, {
            maxHeight: '0px',
            opacity: '0',
            paddingTop: '0',
            paddingBottom: '0',
          });

          if (expandIcon) {
            expandIcon.setAttribute('d', 'M8 10l4 4 4-4');
          }
          expandButton.title = 'Expand function details';
        });

        // Hide after animation completes
        setTimeout(() => {
          if (!blockDiv.classList.contains('expanded')) {
            expandableContent.style.display = 'none';
          }
        }, 250);
      } else {
        // Expand
        blockDiv.classList.add('expanded');

        // Prepare for expansion
        DOMUtils.applyStyles(expandableContent, {
          display: 'block',
          maxHeight: '0px',
          opacity: '0',
          paddingTop: '0',
          paddingBottom: '0',
        });

        // Calculate target height with padding
        const targetHeight = expandableContent.scrollHeight + 24; // 12px top + 12px bottom padding

        requestAnimationFrame(() => {
          DOMUtils.applyStyles(expandableContent, {
            maxHeight: targetHeight + 'px',
            opacity: '1',
            paddingTop: '12px',
            paddingBottom: '12px',
          });

          if (expandIcon) {
            expandIcon.setAttribute('d', 'M16 14l-4-4-4 4');
          }
          expandButton.title = 'Collapse function details';
        });

        // Release the height clamp after the animation so later content isn't clipped.
        PerformanceUtils.setManagedTimeout(
          'expand-' + blockDiv.getAttribute('data-block-id'),
          () => {
            if (blockDiv.classList.contains('expanded')) {
              expandableContent.style.maxHeight = 'none';
            }
          },
          450,
        );
      }
    };

    // Attach click handlers once; renderFunctionCall calls this every pass.
    if (!(expandButton as any)._wired) {
      expandButton.onclick = toggleExpandCollapse;

      // Make entire function-name area clickable
      const functionNameElement = blockDiv.querySelector('.function-name') as HTMLDivElement;
      if (functionNameElement) {
        DOMUtils.applyStyles(functionNameElement, {
          cursor: 'pointer',
        });
        functionNameElement.onclick = toggleExpandCollapse;
      }

      (expandButton as any)._wired = true;
    }
  },
};

// Parameter element utilities
const ParamElementUtils = {
  createParamName: (name: string, paramId: string): HTMLDivElement => {
    const paramNameElement = DOMUtils.createElement<HTMLDivElement>('div', 'param-name', { 'data-param-id': paramId });
    paramNameElement.textContent = name;
    return paramNameElement;
  },

  createParamValue: (paramId: string): HTMLDivElement => {
    const paramValueElement = DOMUtils.createElement<HTMLDivElement>('div', 'param-value', {
      'data-param-id': paramId,
    });

    DOMUtils.applyStyles(paramValueElement, STREAMING_STYLES.paramValue);
    return paramValueElement;
  },

  createStreamingContent: (
    paramValueElement: HTMLDivElement,
  ): { preElement: HTMLPreElement; contentWrapper: HTMLDivElement } => {
    paramValueElement.innerHTML = '';

    const contentWrapper = DOMUtils.createElement<HTMLDivElement>('div', 'content-wrapper');
    DOMUtils.applyStyles(contentWrapper, STREAMING_STYLES.contentWrapper);

    const preElement = DOMUtils.createElement<HTMLPreElement>('pre');
    DOMUtils.applyStyles(preElement, STREAMING_STYLES.pre);

    contentWrapper.appendChild(preElement);
    paramValueElement.appendChild(contentWrapper);

    return { preElement, contentWrapper };
  },

  updateContent: (preElement: HTMLPreElement, displayValue: string): void => {
    const current = preElement.textContent || '';
    if (current === displayValue) return;
    // Append only the new tail when content grows monotonically (the common streaming case)
    // to avoid replacing the whole text node (and the opacity flash it used to cause).
    const first = preElement.firstChild;
    if (
      displayValue.startsWith(current) &&
      current.length > 0 &&
      first?.nodeType === Node.TEXT_NODE &&
      !first.nextSibling
    ) {
      (first as Text).appendData(displayValue.slice(current.length));
    } else {
      preElement.textContent = displayValue;
    }
  },

  handleStreamingState: (
    paramNameElement: HTMLDivElement,
    paramValueElement: HTMLDivElement,
    paramId: string,
    isStreaming: boolean,
  ): void => {
    const timeoutKey = `streaming-timeout-${paramId}`;
    PerformanceUtils.cleanupTimeout(timeoutKey);

    if (isStreaming) {
      if (!paramNameElement.classList.contains('streaming-param-name')) {
        paramNameElement.classList.add('streaming-param-name');
      }
      paramValueElement.setAttribute('data-streaming', 'true');

      if (!paramValueElement.hasAttribute('data-streaming-styled')) {
        DOMUtils.applyStyles(paramValueElement, {
          willChange: 'scroll-position, contents',
          containIntrinsicSize: 'auto 1.2em',
        });

        ParamElementUtils.checkAndApplyOverflow(paramValueElement);
        paramValueElement.setAttribute('data-streaming-styled', 'true');
      }

      scrollToEnd(paramValueElement);
      // Streaming state is cleared only when the parser reports the param complete
      // (the else branch below) — no timeout-based teardown that caused collapse/re-expand churn.
    } else {
      if (paramNameElement.classList.contains('streaming-param-name')) {
        setTimeout(() => {
          paramNameElement.classList.remove('streaming-param-name');
          paramValueElement.removeAttribute('data-streaming');
          paramValueElement.removeAttribute('data-streaming-styled');
          DOMUtils.applyStyles(paramValueElement, {
            willChange: 'auto',
            containIntrinsicSize: 'auto',
          });
        }, 100);
      }

      setTimeout(() => ParamElementUtils.checkAndApplyOverflow(paramValueElement), 200);
    }
  },

  checkAndApplyOverflow: (paramValueElement: HTMLDivElement): void => {
    const needsScroll = paramValueElement.scrollHeight > 300;
    const hasScroll = paramValueElement.style.overflow === 'auto';

    if (needsScroll && !hasScroll) {
      DOMUtils.applyStyles(paramValueElement, {
        overflow: 'auto',
        maxHeight: '300px',
        scrollBehavior: 'smooth',
        scrollbarWidth: 'thin',
      });
    } else if (!needsScroll && hasScroll) {
      DOMUtils.applyStyles(paramValueElement, {
        overflow: 'visible',
        maxHeight: 'none',
      });
    }
  },
};

/**
 * Render the card of ONE call. A code block may hold several calls: each has its own `cardId` and segment of
 * the text, and so its own name, call_id, parameters and status.
 */
const renderCard = (
  block: HTMLPreElement,
  cardId: string,
  cardContent: string,
  cardInfo: { functionName: string | null; callId: string | null; description: string | null; isComplete: boolean },
): void => {
  const isComplete = cardInfo.isComplete;

  let existingDiv = renderedFunctionBlocks.get(cardId);
  if (!existingDiv) {
    existingDiv = document.querySelector<HTMLDivElement>(`.function-block[data-block-id="${cardId}"]`) || undefined;
    if (existingDiv) renderedFunctionBlocks.set(cardId, existingDiv);
  }

  let isNewRender = false;
  let previousCompletionStatus: boolean | null = null;
  if (!existingDiv) {
    isNewRender = true;
  } else {
    previousCompletionStatus = existingDiv.classList.contains('function-complete');
  }

  const rawContent = cardContent;
  const functionName = cardInfo.functionName || 'function';
  const callId = cardInfo.callId || `block-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  const description = cardInfo.description;
  const parameters = extractJSONParameters(rawContent);

  const blockDiv = existingDiv || DOMUtils.createElement<HTMLDivElement>('div');

  if (isNewRender) {
    blockDiv.className = 'function-block';
    blockDiv.setAttribute('data-block-id', cardId);
    applyThemeClass(blockDiv);
    renderedFunctionBlocks.set(cardId, blockDiv);
    blockDiv.classList.remove('expanded', 'auto-expanded');
  }

  if (!isNewRender) {
    const justCompleted = previousCompletionStatus === false && isComplete;
    if (justCompleted) {
      blockDiv.classList.remove('function-loading');
      blockDiv.classList.add('function-complete');
      blockDiv.querySelector('.spinner')?.remove();
      clearInterrupted(blockDiv);
    }
  } else {
    if (!isComplete) {
      blockDiv.classList.add('function-loading');
    }
  }

  let functionNameElement = blockDiv.querySelector<HTMLDivElement>('.function-name');
  if (!functionNameElement) {
    functionNameElement = BlockElementUtils.createFunctionNameSection(functionName, isComplete);
    blockDiv.appendChild(functionNameElement);
  } else {
    const nameText = functionNameElement.querySelector<HTMLSpanElement>('.function-name-text');
    if (nameText) DOMUtils.updateTextIfChanged(nameText, functionName);
  }

  let expandButton = functionNameElement?.querySelector('.expand-button') as HTMLButtonElement | null;
  let expandableContent = blockDiv.querySelector('.expandable-content') as HTMLDivElement | null;

  if (!expandButton && functionNameElement) {
    expandButton = BlockElementUtils.createExpandButton();
    const rightSection = functionNameElement.querySelector('.function-name-right');
    if (rightSection) {
      rightSection.appendChild(expandButton);
    } else {
      functionNameElement.appendChild(expandButton);
    }
  }

  if (!expandableContent) {
    expandableContent = BlockElementUtils.createExpandableContent();
    blockDiv.appendChild(expandableContent);
    if (isNewRender) {
      DOMUtils.applyStyles(expandableContent, {
        display: 'none',
        maxHeight: '0px',
        opacity: '0',
        paddingTop: '0',
        paddingBottom: '0',
      });
    }
  }

  if (expandButton && expandableContent) {
    BlockElementUtils.setupExpandCollapse(blockDiv, expandButton, expandableContent);
  }

  if (description && functionNameElement) {
    const leftSection = functionNameElement.querySelector('.function-name-left') as HTMLDivElement;
    if (leftSection && !leftSection.querySelector('.function-description')) {
      DOMUtils.applyStyles(leftSection, {
        flexDirection: 'column',
        alignItems: 'flex-start',
      });

      const descriptionElement = DOMUtils.createElement<HTMLDivElement>('div', 'function-description');
      descriptionElement.textContent = description;
      DOMUtils.applyStyles(descriptionElement, {
        fontSize: '12px',
        color: 'inherit',
        marginTop: '4px',
        fontStyle: 'bold',
        lineHeight: '1.4',
        display: 'block',
        opacity: '0.8',
      });

      leftSection.appendChild(descriptionElement);
    }
  }

  let paramsContainer = blockDiv.querySelector<HTMLDivElement>('.function-params');
  if (!paramsContainer) {
    paramsContainer = DOMUtils.createElement<HTMLDivElement>('div', 'function-params');
    DOMUtils.applyStyles(paramsContainer, STREAMING_STYLES.paramsContainer);
    expandableContent!.appendChild(paramsContainer);
  }

  Object.entries(parameters).forEach(([paramName, extractedValue]) => {
    // JSON param streams until this segment's function_call_end arrives.
    const isParamStreaming = !isComplete;
    const paramId = `${cardId}-${paramName}`;
    PerformanceUtils.batchStreamingUpdate(paramId, () => {
      createOrUpdateParamElement(paramsContainer!, paramName, extractedValue, cardId, isParamStreaming);
    });
  });

  if (isComplete && blockDiv.classList.contains('auto-expanded')) {
    AutoExpandUtils.scheduleAutoCollapse(blockDiv, 1500);
  }

  if (isNewRender) {
    if (block.parentNode) {
      // insertBefore(card, block) in segment order stacks card0..cardN above the hidden pre.
      block.parentNode.insertBefore(blockDiv, block);
      blockDiv._mcpSource = block;
      block.style.display = 'none';
    } else {
      return;
    }
  }

  let buttonContainer = blockDiv.querySelector<HTMLDivElement>('.function-buttons');
  if (!buttonContainer) {
    buttonContainer = DOMUtils.createElement<HTMLDivElement>('div', 'function-buttons');
    // Holds the status badge; clicks there must not toggle the card open.
    buttonContainer.onclick = e => e.stopPropagation();
    const headerRight = blockDiv.querySelector('.function-name-right');
    if (headerRight) headerRight.insertBefore(buttonContainer, headerRight.querySelector('.expand-button'));
    else blockDiv.appendChild(buttonContainer);
  }

  if (isComplete) {
    if (!blockDiv.querySelector('.raw-toggle')) {
      addRawToggle(expandableContent!, rawContent);
    }

    blockDiv.dataset.mcpFunctionName = functionName;
    blockDiv.dataset.mcpCallId = callId;
    blockDiv._mcpCallMeta = {
      functionName,
      callId,
      params: parameters,
      rawContent,
    };
    ensureCardStatusBadge(buttonContainer!);
  }
};

const clearInterrupted = (card: HTMLElement): void => {
  card.classList.remove('function-stalled');
  card.querySelector('.stalled-indicator')?.remove();
};

/** The reply ended before this call was complete: say so instead of spinning forever. Undone if it completes. */
export const setCardInterrupted = (card: HTMLElement): void => {
  if (card.classList.contains('function-stalled')) return;
  card.classList.remove('function-loading');
  card.classList.add('function-stalled');
  card.querySelector('.spinner')?.remove();
  const indicator = DOMUtils.createElement<HTMLDivElement>('div', 'stalled-indicator');
  indicator.textContent = 'The reply ended before this tool call was complete, so it did not run.';
  card.appendChild(indicator);
};

/**
 * Render the cards of a code block that holds tool calls. Returns false if it holds none.
 */
export const renderFunctionCall = (block: HTMLPreElement): boolean => {
  // A target inside another target (or inside a card) would show the same call twice.
  if (block.parentElement?.closest(AISTUDIO.codeBlockText.sel)) return false;
  if (block.closest('.function-block')) return false;

  const text = getCodeBlockText(block);
  const { hasFunctionCalls, isComplete } = detectFunctionCalls(text);
  if (!hasFunctionCalls) return false;

  const blockId =
    block.getAttribute('data-block-id') || `block-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

  // The cards of one block are blockId, blockId-s1, blockId-s2, ...
  const segments = splitJSONFunctionSegments(text);
  if (segments.length === 0) segments.push(text); // the first line is still being typed out
  const cardIdOf = (index: number) => (index === 0 ? blockId : `${blockId}-s${index}`);

  // Nothing left to do once the block and the card of its last call are complete.
  const lastCard = document.querySelector(`.function-block[data-block-id="${cardIdOf(segments.length - 1)}"]`);
  if (isComplete && lastCard?.classList.contains('function-complete')) return false;

  processedElements.add(block);
  block.setAttribute('data-block-id', blockId);
  segments.forEach((segment, i) => renderCard(block, cardIdOf(i), segment, analyzeJSONSegment(segment)));
  return true;
};

/**
 * Create or update a parameter element in the function block
 */
const createOrUpdateParamElement = (
  container: HTMLDivElement,
  name: string,
  value: any,
  blockId: string,
  isStreaming: boolean,
): void => {
  const paramId = `${blockId}-${name}`;
  let paramNameElement = container.querySelector<HTMLDivElement>(`.param-name[data-param-id="${paramId}"]`);
  let paramValueElement = container.querySelector<HTMLDivElement>(`.param-value[data-param-id="${paramId}"]`);

  if (!paramNameElement) {
    paramNameElement = ParamElementUtils.createParamName(name, paramId);
    container.appendChild(paramNameElement);
  }

  if (!paramValueElement) {
    paramValueElement = ParamElementUtils.createParamValue(paramId);
    container.appendChild(paramValueElement);
  }

  // Update content if changed
  const displayValue = typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
  const currentValue = paramValueElement.getAttribute('data-current-value');

  // The last update may bring no new text: it still has to end the streaming state, or the card never collapses.
  if (currentValue === displayValue && !isStreaming && !paramValueElement.hasAttribute('data-streaming')) {
    return;
  }

  paramValueElement.setAttribute('data-current-value', displayValue);

  // Handle streaming vs static content
  if (isStreaming || paramValueElement.hasAttribute('data-streaming')) {
    let preElement = paramValueElement.querySelector('pre') as HTMLPreElement;
    let contentWrapper = paramValueElement.querySelector('.content-wrapper') as HTMLDivElement;

    if (!preElement || !contentWrapper) {
      const elements = ParamElementUtils.createStreamingContent(paramValueElement);
      preElement = elements.preElement;
      contentWrapper = elements.contentWrapper;
    }

    // The outer batchStreamingUpdate already coalesces at ~60fps; write synchronously
    // instead of deferring through another rAF (which added ~1 frame + risked interleaving).
    ParamElementUtils.updateContent(preElement, displayValue);
  } else {
    if (paramValueElement.textContent !== displayValue) {
      paramValueElement.textContent = displayValue;
    }
  }

  ParamElementUtils.handleStreamingState(paramNameElement, paramValueElement, paramId, isStreaming);

  // Handle auto-expansion for streaming content
  if (isStreaming) {
    const blockDiv = container.closest('.function-block') as HTMLDivElement;
    if (blockDiv && !blockDiv.classList.contains('expanded')) {
      AutoExpandUtils.expandBlock(blockDiv);
    }
  }
};
