// Core type definitions used throughout the application

/**
 * Configuration options for the function call renderer
 */
export interface FunctionCallRendererConfig {
  knownLanguages: string[];
  handleLanguageTags: boolean;
  maxLinesAfterLangTag: number;
  targetSelectors: string[];
  enableDirectMonitoring: boolean;
  streamingContainerSelectors: string[];
  function_result_selector?: string[];
  updateThrottle: number;
  streamingMonitoringInterval: number;
  largeContentThreshold: number;
  progressiveUpdateInterval: number;
  maxContentPreviewLength: number;
  usePositionFixed: boolean;
  stabilizeTimeout: number;
  debug: boolean;
  // Theme detection
  useHostTheme: boolean;
  // Stalled stream detection
  enableStalledStreamDetection: boolean;
  stalledStreamTimeout: number;
  stalledStreamCheckInterval: number;
}

/**
 * Parameter data extracted from function calls
 */
export interface Parameter {
  name: string;
  value: string;
  isComplete: boolean;
  isNew?: boolean;
  isStreaming?: boolean;
  originalContent?: string;
  isLargeContent?: boolean;
  contentLength?: number;
  truncated?: boolean;
  isIncompleteTag?: boolean;
}

/**
 * Information about a function call detection
 */
export interface FunctionInfo {
  hasFunctionCalls: boolean;
  isComplete: boolean;
  hasInvoke: boolean;
  hasParameters: boolean;
  hasClosingTags: boolean;
  languageTag: string | null;
  detectedBlockType: string | null;
  partialTagDetected: boolean;
  invokeName?: string;
  textContent?: string;
  description?: string;
}

/**
 * Interface for tracking partial parameter state during streaming
 */
export interface PartialParameterState {
  [paramName: string]: string;
}
