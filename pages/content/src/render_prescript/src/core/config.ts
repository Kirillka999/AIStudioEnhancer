import type { FunctionCallRendererConfig } from './types';
import { AISTUDIO } from '../../../aistudio/dom';

/**
 * Configuration for the function call renderer
 */
export const CONFIG: FunctionCallRendererConfig = {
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
  streamingContainerSelectors: ['.pre'],
  // Scoped to the user turn: bare 'ms-text-chunk' also matches assistant chunks.
  functionResultSelector: AISTUDIO.userTextChunk.sel,
  debug: true,
};
