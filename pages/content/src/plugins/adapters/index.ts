/**
 * Adapter Plugins Export Module
 * 
 * This file exports all available adapter plugins for AIStudioEnhancer.
 */

export { BaseAdapterPlugin } from './base.adapter';
export { AIStudioAdapter } from './aistudio.adapter';


// Export types
export type { 
  AdapterPlugin, 
  AdapterConfig, 
  PluginRegistration,
  AdapterCapability,
  PluginContext 
} from '../plugin-types';
