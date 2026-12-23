import type { FunctionCallRendererConfig } from './types';
import { AISTUDIO } from '../../../aistudio/dom';

/**
 * Configuration for the function call renderer
 */
export const CONFIG: FunctionCallRendererConfig = {
  targetSelectors: ['pre'],
  streamingContainerSelectors: ['.pre'],
  // Scoped to the user turn: bare 'ms-text-chunk' also matches assistant chunks.
  functionResultSelector: AISTUDIO.userTextChunk.sel,
  debug: true,
};
