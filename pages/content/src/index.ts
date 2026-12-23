/**
 * Content script entry point: renders tool-call cards and starts the services.
 */
import './tailwind-input.css';
import { createLogger, initializeLogger } from '@extension/shared/lib/logger';
import { contextBridge } from './core/context-bridge';
import { initDevDebugInspector } from './dev/debug-inspector';
import { initialize as initializeRenderer } from './render_prescript/src/index';
import { cleanupAllServices, initializeAllServices } from './services';

const logger = createLogger('content_script');

initializeLogger();

if (import.meta.env.MODE === 'development') {
  initDevDebugInspector();
}

// First, so raw tool-call text is replaced by its card before it is painted. A renderer failure
// must not take the services (composer, queue, tool loop) down with it.
try {
  initializeRenderer();
} catch (error) {
  logger.error('Could not start the tool-call renderer:', error);
}

initializeAllServices().catch(error => logger.error('Could not start the services:', error));

window.addEventListener('beforeunload', () => {
  void cleanupAllServices();
  contextBridge.cleanup();
});
