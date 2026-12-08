import type { FunctionCallRendererConfig } from './types';
import { AISTUDIO } from '../../../aistudio/dom';

/**
 * Default configuration for the function call renderer
 */
export const DEFAULT_CONFIG: FunctionCallRendererConfig = {
  knownLanguages: [
    'xml',
    'html',
    'python',
    'javascript',
    'js',
    'ruby',
    'bash',
    'shell',
    'css',
    'json',
    'java',
    'c',
    'cpp',
    'csharp',
    'php',
    'typescript',
    'ts',
    'go',
    'rust',
    'swift',
    'kotlin',
    'sql',
  ],
  handleLanguageTags: true,
  maxLinesAfterLangTag: 3,
  targetSelectors: ['pre'],
  enableDirectMonitoring: true,
  streamingContainerSelectors: ['.pre'],
  // Scoped to the user turn: bare 'ms-text-chunk' also matches assistant chunks.
  function_result_selector: [AISTUDIO.userTextChunk.sel],
  updateThrottle: 25,
  streamingMonitoringInterval: 100,
  largeContentThreshold: Number.MAX_SAFE_INTEGER,
  progressiveUpdateInterval: 250,
  maxContentPreviewLength: Number.MAX_SAFE_INTEGER,
  usePositionFixed: false,
  stabilizeTimeout: 500,
  debug: true,
  // Theme detection
  useHostTheme: true,
  // Stalled stream detection - defaults
  enableStalledStreamDetection: true,
  stalledStreamTimeout: 3000, // 3 seconds before marking a stream as stalled
  stalledStreamCheckInterval: 1000, // Check every 1 second
};

/**
 * The active configuration - use this as the main config export
 */
export const CONFIG: FunctionCallRendererConfig = { ...DEFAULT_CONFIG };

// Re-export the config interface and utility functions
export type { FunctionCallRendererConfig };
