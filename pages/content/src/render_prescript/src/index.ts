import type { FunctionCallRendererConfig } from './core/config';
import { CONFIG } from './core/config';
import { styles } from './renderer/styles';
import {
  processFunctionCalls,
  checkForUnprocessedFunctionCalls,
  startDirectMonitoring,
  stopDirectMonitoring,
  processFunctionResults,
  checkForUnprocessedFunctionResults,
  startFunctionResultMonitoring,
  stopFunctionResultMonitoring,
  initializeFunctionResultObserver,
} from './observer/index';
import {
  setCardExecutionState,
  setCardExecutionResult,
  setCardInterrupted,
  type CardExecutionState,
  type RenderedFunctionCallMeta,
} from './renderer/index';
import { startThemeMonitoring } from './utils/themeDetector';
import { runStorageCleanup } from './mcpexecute/storage';
import { createLogger } from '@extension/shared/lib/logger';

// Ensure styles are injected only once

const logger = createLogger('RenderPrescript');

let stylesInjected = false;
const injectStyles = () => {
  if (stylesInjected) return;
  if (typeof document === 'undefined') return; // Guard against non-browser env
  const styleElement = document.createElement('style');
  styleElement.textContent = styles;
  document.head.appendChild(styleElement);
  stylesInjected = true;
};

// Main initialization function
const initializeRenderer = () => {
  // Guard against running in non-browser environments
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    logger.debug('Function Call Renderer: Not running in a browser environment.');
    return;
  }

  injectStyles();

  // Prune stored function history + schedule periodic cleanup (idempotent).
  runStorageCleanup();

  processFunctionCalls(); // Initial processing of existing blocks

  // Process function results if selectors are configured
  if (CONFIG.function_result_selector && CONFIG.function_result_selector.length > 0) {
    processFunctionResults(); // Initial processing of existing function results
  }

  // Initialize the mutation observer
  startDirectMonitoring(); // Start direct monitoring if enabled
  startThemeMonitoring();

  // Initialize the function result observer if selectors are configured
  if (CONFIG.function_result_selector && CONFIG.function_result_selector.length > 0) {
    initializeFunctionResultObserver(); // Start the function result observer
  }

  logger.debug('Function call renderer initialized with improved parameter extraction and streaming support.');
};

// Configuration function
const configure = (options: Partial<FunctionCallRendererConfig>) => {
  let monitoringRestart = false;

  // Override specific options if provided, respecting the original script's logic
  const userOptions = { ...options }; // Clone to avoid modifying the input

  // Force specific settings from the original script (if desired)
  CONFIG.maxContentPreviewLength = Number.MAX_SAFE_INTEGER;

  // Apply user overrides selectively
  if (userOptions.knownLanguages !== undefined) CONFIG.knownLanguages = [...userOptions.knownLanguages];
  if (userOptions.handleLanguageTags !== undefined) CONFIG.handleLanguageTags = !!userOptions.handleLanguageTags;
  if (userOptions.maxLinesAfterLangTag !== undefined) CONFIG.maxLinesAfterLangTag = userOptions.maxLinesAfterLangTag;
  if (userOptions.enableDirectMonitoring !== undefined) {
    CONFIG.enableDirectMonitoring = !!userOptions.enableDirectMonitoring;
    monitoringRestart = true;
  }
  if (userOptions.streamingContainerSelectors !== undefined)
    CONFIG.streamingContainerSelectors = [...userOptions.streamingContainerSelectors];
  if (userOptions.function_result_selector !== undefined) {
    const oldLength = CONFIG.function_result_selector?.length || 0;
    CONFIG.function_result_selector = [...userOptions.function_result_selector];

    // If function_result_selector was empty before and now has items, or vice versa,
    // we need to restart monitoring
    if (
      (oldLength === 0 && CONFIG.function_result_selector.length > 0) ||
      (oldLength > 0 && CONFIG.function_result_selector.length === 0)
    ) {
      monitoringRestart = true;
    }
  }
  // Allow user to override forced settings if they provide them
  if (userOptions.maxContentPreviewLength !== undefined)
    CONFIG.maxContentPreviewLength = userOptions.maxContentPreviewLength;
  if (userOptions.debug !== undefined) CONFIG.debug = !!userOptions.debug;

  if (monitoringRestart) {
    // Restart function call monitoring
    stopDirectMonitoring();
    if (CONFIG.enableDirectMonitoring) {
      startDirectMonitoring();
    }

    // Restart function result monitoring if selectors are configured
    stopFunctionResultMonitoring();
    if (CONFIG.function_result_selector && CONFIG.function_result_selector.length > 0) {
      startFunctionResultMonitoring();
    }
  }

  logger.debug('Function call renderer configuration updated:', CONFIG);

  // Re-process immediately after config change might be needed
  processFunctionCalls();
};

// Debug helper for JSON parser
if (typeof window !== 'undefined') {
  (window as any).enableJSONDebug = () => {
    (window as any).__DEBUG_JSON_PARSER = true;
    logger.debug('JSON parser debug logging enabled. Refresh or trigger a function call to see logs.');
  };
  (window as any).disableJSONDebug = () => {
    (window as any).__DEBUG_JSON_PARSER = false;
    logger.debug('JSON parser debug logging disabled.');
  };
}

// --- Exports for potential module usage ---
export {
  CONFIG,
  styles,
  processFunctionCalls,
  checkForUnprocessedFunctionCalls,
  processFunctionResults,
  checkForUnprocessedFunctionResults,
  startDirectMonitoring,
  stopDirectMonitoring,
  startFunctionResultMonitoring,
  stopFunctionResultMonitoring,
  configure as configureFunctionCallRenderer,
  initializeRenderer as initialize,
  setCardExecutionState,
  setCardExecutionResult,
  setCardInterrupted,
};

export type { FunctionCallRendererConfig, CardExecutionState, RenderedFunctionCallMeta };
