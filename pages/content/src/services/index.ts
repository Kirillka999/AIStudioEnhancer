/**
 * Services Index
 *
 * Centralized export & lifecycle point for all application services.
 */

import { createLogger } from '@extension/shared/lib/logger';
import { systemInstructionsService } from './system-instructions.service';
import { composerBridge } from './composer-bridge';
import { toolTurnOrchestrator } from './tool-turn-orchestrator';
import { networkResponseStore } from './network-response-store';

const logger = createLogger('Services Index');

export {
  AutomationService,
  automationService,
  initializeAutomationService,
  cleanupAutomationService,
  type AutomationState,
  type ToolExecutionCompleteDetail,
} from './automation.service';

export { SystemInstructionsService, systemInstructionsService } from './system-instructions.service';
export { ComposerBridge, composerBridge, type QueuedUserMessage, type ToolRunBannerState } from './composer-bridge';
export { ToolTurnOrchestrator, toolTurnOrchestrator } from './tool-turn-orchestrator';
export { networkResponseStore } from './network-response-store';

export async function initializeAllServices(): Promise<void> {
  logger.debug('[Services] Initializing all application services...');

  try {
    networkResponseStore.initialize();
    composerBridge.initialize();
    systemInstructionsService.initialize();
    toolTurnOrchestrator.initialize();

    logger.debug('[Services] All services initialized successfully');
  } catch (error) {
    logger.error('[Services] Error initializing services:', error);
    throw error;
  }
}

export async function cleanupAllServices(): Promise<void> {
  logger.debug('[Services] Cleaning up all application services...');

  try {
    toolTurnOrchestrator.cleanup();
    systemInstructionsService.cleanup();
    composerBridge.cleanup();
    networkResponseStore.cleanup();

    logger.debug('[Services] All services cleaned up successfully');
  } catch (error) {
    logger.error('[Services] Error cleaning up services:', error);
  }
}
