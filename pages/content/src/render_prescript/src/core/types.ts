// Core type definitions used throughout the application

/**
 * Configuration options for the function call renderer
 */
export interface FunctionCallRendererConfig {
  targetSelectors: string[];
  streamingContainerSelectors: string[];
  functionResultSelector: string;
  debug: boolean;
}
