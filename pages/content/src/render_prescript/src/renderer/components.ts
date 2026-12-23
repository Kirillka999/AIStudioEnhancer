const MAX_RESULT_DISPLAY_CHARS = 20000; // ponytail: hard display cap; raw text stays intact for insert/copy

const formatDuration = (ms: number): string => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`);

// SVG icons as constants for reuse
const ICONS = {
  CODE: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z" fill="currentColor"/></svg>',
  PLAY: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
  INSERT:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M16 12l-7-7v4H2v6h7v4l7-7z" fill="currentColor"/></svg>',
  ATTACH:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="2" width="16" height="20" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 6h8M8 10h8M8 14h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  SPINNER:
    '<svg width="16" height="16" viewBox="0 0 50 50"><circle cx="25" cy="25" r="20" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-dasharray="31.4 31.4" transform="rotate(-90 25 25)"><animateTransform attributeName="transform" type="rotate" from="0 25 25" to="360 25 25" dur="0.8s" repeatCount="indefinite"/></circle></svg>',
};

// Performance utility: Object pooling for DOM elements
class ElementPool {
  private static pools = new Map<string, HTMLElement[]>();

  static get(tagName: string, className?: string): HTMLElement {
    const key = `${tagName}:${className || ''}`;
    const pool = this.pools.get(key) || [];

    if (pool.length > 0) {
      const element = pool.pop()!;
      // Reset element state
      element.innerHTML = '';
      element.className = className || '';
      element.removeAttribute('style');
      return element;
    }

    const element = document.createElement(tagName);
    if (className) element.className = className;
    return element;
  }

  static release(element: HTMLElement): void {
    const key = `${element.tagName.toLowerCase()}:${element.className}`;
    const pool = this.pools.get(key) || [];

    if (pool.length < 10) {
      // Limit pool size
      pool.push(element);
      this.pools.set(key, pool);
    }
  }
}

// Performance utility: Create optimized DOM elements with minimal reflows
const createOptimizedElement = (
  tagName: string,
  options: {
    className?: string;
    textContent?: string;
    innerHTML?: string;
    styles?: Record<string, string>;
    attributes?: Record<string, string>;
  } = {},
): HTMLElement => {
  const element = ElementPool.get(tagName, options.className);

  // Batch DOM operations to minimize reflows
  if (options.textContent) element.textContent = options.textContent;
  if (options.innerHTML) element.innerHTML = options.innerHTML;

  if (options.styles) {
    Object.assign(element.style, options.styles);
  }

  if (options.attributes) {
    Object.entries(options.attributes).forEach(([key, value]) => {
      element.setAttribute(key, value);
    });
  }

  return element;
};
/** Add a "View raw" button that shows the text of the call. */
export const addRawToggle = (container: HTMLElement, rawContent: string): void => {
  const rawPanel = createOptimizedElement('div', {
    className: 'function-results-panel xml-results-panel',
    styles: {
      display: 'none',
      marginTop: '12px',
      marginBottom: '4px',
    },
  });

  const rawPre = createOptimizedElement('pre', {
    textContent: rawContent,
    styles: {
      whiteSpace: 'pre-wrap',
      margin: '0',
      padding: '12px',
      fontFamily: 'inherit',
      fontSize: '13px',
      lineHeight: '1.5',
    },
  });
  rawPanel.appendChild(rawPre);

  const toggleBtn = createOptimizedElement('button', {
    className: 'raw-toggle',
    innerHTML: `${ICONS.CODE}<span>View raw</span>`,
    styles: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '6px',
    },
  });

  const label = toggleBtn.querySelector('span')!;
  toggleBtn.onclick = () => {
    const show = rawPanel.style.display === 'none';
    rawPanel.style.display = show ? 'block' : 'none';
    label.textContent = show ? 'Hide raw' : 'View raw';
  };

  container.append(toggleBtn, rawPanel);
};

/**
 * Optimized result display with efficient DOM operations and batch processing
 * Performance improvements: reduce DOM queries, batch operations, efficient element creation
 *
 * @param resultsPanel Results panel element
 * @param loadingIndicator Loading indicator element
 * @param success Whether the execution was successful
 * @param result Result or error message
 */
export const displayResult = (
  resultsPanel: HTMLDivElement,
  loadingIndicator: HTMLDivElement,
  success: boolean,
  result: any,
  durationMs?: number,
): void => {
  // Cache attributes for performance
  const callId = resultsPanel.getAttribute('data-call-id') || '';
  const functionName = resultsPanel.getAttribute('data-function-name') || '';

  // Efficient cleanup of previous results
  const cleanupPreviousResults = () => {
    // Remove loading indicator if present
    if (loadingIndicator.parentNode === resultsPanel) {
      resultsPanel.removeChild(loadingIndicator);
    }

    // Batch remove existing result content
    const existingResults = resultsPanel.querySelectorAll(
      '.function-result-success, .function-result-error, .result-header',
    );
    existingResults.forEach(el => resultsPanel.removeChild(el));

    // Remove previous button container
    const existingButtonContainer = resultsPanel.nextElementSibling;
    if (existingButtonContainer?.classList.contains('insert-button-container')) {
      existingButtonContainer.parentNode?.removeChild(existingButtonContainer);
    }
  };

  // Optimized error message processing
  const processErrorMessage = (errorResult: any): string => {
    let errorMessage = '';

    if (typeof errorResult === 'string') {
      errorMessage = errorResult;
    } else if (errorResult && typeof errorResult === 'object') {
      errorMessage = errorResult.message || 'An unknown error occurred';
    } else {
      errorMessage = 'An unknown error occurred';
    }

    // Optimize server error message handling
    if (typeof errorMessage === 'string') {
      const errorMap = {
        SERVER_UNAVAILABLE: 'Server is disconnected. Please check your connection settings.',
        CONNECTION_ERROR: 'Connection to server failed. Please try reconnecting.',
        RECONNECT_ERROR: 'Connection to server failed. Please try reconnecting.',
        SERVER_ERROR: 'Server error occurred. Please check server status.',
      };

      for (const [key, message] of Object.entries(errorMap)) {
        if (errorMessage.includes(key)) {
          return message;
        }
      }
    }

    return errorMessage;
  };

  // Clean up previous results
  cleanupPreviousResults();
  loadingIndicator.style.display = 'none';
  resultsPanel.classList.add('collapsed'); // start compact on every (re)render

  const CHEVRON =
    '<svg class="result-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
    'xmlns="http://www.w3.org/2000/svg"><path d="M8 10l4 4 4-4" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const makeSummaryHeader = (
    ok: boolean,
    copyText: string,
    charCount: number,
    errorInline?: string,
  ): HTMLDivElement => {
    const header = createOptimizedElement('div', { className: 'result-header' }) as HTMLDivElement;

    const left = createOptimizedElement('span', { className: 'result-header-left' });
    left.appendChild(createOptimizedElement('span', { className: `result-status-dot ${ok ? 'ok' : 'err'}` }));
    // Label: function name (or Result/Error), plus #callId when present.
    const label = ok ? 'Result' : 'Error'; // the card header already names the tool
    left.appendChild(createOptimizedElement('span', { className: 'result-label', textContent: label }));
    if (callId) {
      left.appendChild(createOptimizedElement('span', { className: 'result-callid', textContent: `#${callId}` }));
    }
    if (!ok && errorInline) {
      left.appendChild(createOptimizedElement('span', { className: 'result-error-inline', textContent: errorInline }));
    }
    const metaBits: string[] = [];
    metaBits.push(`${charCount.toLocaleString()} chars`);
    if (typeof durationMs === 'number') metaBits.push(formatDuration(durationMs));
    left.appendChild(createOptimizedElement('span', { className: 'result-meta', textContent: metaBits.join(' · ') }));

    const right = createOptimizedElement('span', { className: 'result-header-right' });
    const copyBtn = createOptimizedElement('button', {
      className: 'result-copy-button',
      textContent: 'Copy',
      attributes: { title: 'Copy result to clipboard', type: 'button' },
    }) as HTMLButtonElement;
    copyBtn.onclick = async e => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(copyText);
        copyBtn.textContent = 'Copied';
      } catch {
        copyBtn.textContent = 'Failed';
      }
      setTimeout(() => (copyBtn.textContent = 'Copy'), 1500);
    };
    right.appendChild(copyBtn);

    const toggleBtn = createOptimizedElement('button', {
      className: 'result-toggle',
      innerHTML: CHEVRON,
      attributes: { title: 'Show details', type: 'button' },
    }) as HTMLButtonElement;
    const toggle = (e: Event) => {
      e.stopPropagation();
      const nowCollapsed = resultsPanel.classList.toggle('collapsed');
      toggleBtn.title = nowCollapsed ? 'Show details' : 'Hide details';
    };
    toggleBtn.onclick = toggle;
    // whole summary row is clickable to expand/collapse (matches function-name pattern)
    header.onclick = toggle;
    right.appendChild(toggleBtn);

    header.appendChild(left);
    header.appendChild(right);
    return header;
  };

  if (success) {
    // Optimized success result processing
    let rawResultText = '';

    // Create result content efficiently
    const resultContent = createOptimizedElement('div', {
      className: 'function-result-success',
    });

    // Raw text: used verbatim for insert/attach/copy and the <function_result> wrapper (contract).
    if (typeof result === 'object' && result !== null) {
      if (result.content && Array.isArray(result.content)) {
        const textParts = result.content
          .filter((item: any) => item.type === 'text' && item.text)
          .map((item: any) => item.text);
        rawResultText = textParts.length > 0 ? textParts.join('\n') : JSON.stringify(result, null, 2);
      } else {
        rawResultText = JSON.stringify(result, null, 2);
      }
    } else {
      rawResultText = String(result);
    }

    // Display text: pretty-print when the raw text itself is JSON.
    let displayText = rawResultText;
    const trimmedResult = rawResultText.trim();
    if (trimmedResult.startsWith('{') || trimmedResult.startsWith('[')) {
      try {
        displayText = JSON.stringify(JSON.parse(trimmedResult), null, 2);
      } catch {
        /* not JSON — keep as-is */
      }
    }

    resultsPanel.appendChild(makeSummaryHeader(true, rawResultText, displayText.length));

    const isTruncated = displayText.length > MAX_RESULT_DISPLAY_CHARS;
    const pre = createOptimizedElement('pre', {
      className: 'result-pre',
      textContent: isTruncated ? displayText.slice(0, MAX_RESULT_DISPLAY_CHARS) : displayText,
    });
    resultContent.appendChild(pre);
    if (isTruncated) {
      const showAll = createOptimizedElement('button', {
        className: 'result-show-all',
        textContent: `Show all (${displayText.length.toLocaleString()} chars)`,
        attributes: { type: 'button' },
      }) as HTMLButtonElement;
      showAll.onclick = () => {
        pre.textContent = displayText;
        showAll.remove();
      };
      resultContent.appendChild(showAll);
    }

    // Add result to panel (no manual Insert / Attach buttons — results are sent automatically in batch)
    resultsPanel.appendChild(resultContent);
  } else {
    // Optimized error result handling
    const errorMessage = processErrorMessage(result);
    const inline = errorMessage.length > 120 ? errorMessage.slice(0, 120) + '…' : errorMessage;

    const resultContent = createOptimizedElement('div', {
      className: 'function-result-error',
      textContent: errorMessage,
    });

    resultsPanel.appendChild(makeSummaryHeader(false, errorMessage, errorMessage.length, inline));
    resultsPanel.appendChild(resultContent);
  }
};

export type CardExecutionState = 'idle' | 'waiting' | 'running' | 'success' | 'error';

/**
 * Ensure a read-only execution status badge exists in the function card header
 * (replaces the old human-clickable Run button).
 */
export const ensureCardStatusBadge = (buttonContainer: HTMLDivElement): HTMLSpanElement => {
  let badge = buttonContainer.querySelector<HTMLSpanElement>('.mcp-exec-status-badge');
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'mcp-exec-status-badge is-idle';
    buttonContainer.appendChild(badge);
  }
  return badge;
};

/**
 * Programmatically update the visual execution status of a rendered function card.
 */
export const setCardExecutionState = (blockDiv: HTMLElement, state: CardExecutionState, detailText?: string): void => {
  blockDiv.classList.remove('exec-waiting', 'exec-running', 'exec-success', 'exec-error');
  if (state !== 'idle') {
    blockDiv.classList.add(`exec-${state}`);
  }

  let buttonContainer = blockDiv.querySelector<HTMLDivElement>('.function-buttons');
  if (!buttonContainer) {
    buttonContainer = document.createElement('div');
    buttonContainer.className = 'function-buttons';
    buttonContainer.onclick = e => e.stopPropagation();
    const headerRight = blockDiv.querySelector('.function-name-right');
    if (headerRight) headerRight.insertBefore(buttonContainer, headerRight.querySelector('.expand-button'));
    else blockDiv.appendChild(buttonContainer);
  }

  const badge = ensureCardStatusBadge(buttonContainer);
  badge.className = `mcp-exec-status-badge is-${state}`;

  if (state === 'idle') {
    badge.innerHTML = '';
    return;
  }

  if (state === 'waiting') {
    badge.innerHTML = `<span class="mcp-status-dot"></span><span>${detailText || 'Queued'}</span>`;
  } else if (state === 'running') {
    badge.innerHTML = `<span class="mcp-status-spinner">${ICONS.SPINNER}</span><span>${detailText || 'Running…'}</span>`;
  } else if (state === 'success') {
    badge.innerHTML = `<span class="mcp-status-dot"></span><span>${detailText || 'Done'}</span>`;
  } else if (state === 'error') {
    badge.innerHTML = `<span class="mcp-status-dot"></span><span>${detailText || 'Error'}</span>`;
  }
};

/**
 * Programmatically render a tool execution result (or error) into a function card's
 * collapsible results panel and update its header status badge.
 */
export const setCardExecutionResult = (
  blockDiv: HTMLElement,
  success: boolean,
  result: any,
  durationMs?: number,
): void => {
  const callId = blockDiv.dataset.mcpCallId || '';
  const functionName = blockDiv.dataset.mcpFunctionName || '';
  const durLabel = typeof durationMs === 'number' ? formatDuration(durationMs) : '';
  const statusLabel = success ? (durLabel ? `Done · ${durLabel}` : 'Done') : durLabel ? `Error · ${durLabel}` : 'Error';

  setCardExecutionState(blockDiv, success ? 'success' : 'error', statusLabel);

  let resultsPanel = blockDiv.querySelector<HTMLDivElement>(':scope > .function-results-panel');
  if (!resultsPanel) {
    resultsPanel = createOptimizedElement('div', {
      className: 'function-results-panel collapsed',
      styles: {
        display: 'block',
        overflow: 'hidden',
      },
      attributes: {
        'data-call-id': callId,
        'data-function-name': functionName,
      },
    }) as HTMLDivElement;
    blockDiv.appendChild(resultsPanel);
  } else {
    resultsPanel.setAttribute('data-call-id', callId);
    resultsPanel.setAttribute('data-function-name', functionName);
    resultsPanel.style.display = 'block';
  }

  const loadingIndicator = createOptimizedElement('div', {
    className: 'function-results-loading',
    textContent: 'Running…',
  }) as HTMLDivElement;

  displayResult(resultsPanel, loadingIndicator, success, result, durationMs);
};
