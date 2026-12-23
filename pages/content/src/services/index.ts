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
import { customSttService } from './custom-stt.service';
import { abTestBlockerService } from './ab-test-blocker.service';
import { quoteSelectionService } from './quote-selection.service';
import { typeAnywhereService } from './type-anywhere.service';
import { winterEffectsService } from './winter-effects.service';
import { runSettingsUiService } from '../components/runSettings';
import { chatNavigation } from '../aistudio/navigation';
import { registerProbes, startProbeSampling, stopProbeSampling } from '../aistudio/probes';

const logger = createLogger('Services Index');

export { SystemInstructionsService, systemInstructionsService } from './system-instructions.service';
export { ComposerBridge, composerBridge, type QueuedUserMessage } from './composer-bridge';
export {
  promptAttachmentsBridge,
  type AttachmentKind,
  type PromptAttachmentsState,
  type QueuedAttachmentSummary,
} from './prompt-attachments-bridge';
export { ToolTurnOrchestrator, toolTurnOrchestrator } from './tool-turn-orchestrator';
export { networkResponseStore } from './network-response-store';
export { customSttService, buildSttWebSocketUrl } from './custom-stt.service';
export { abTestBlockerService, type AbTestBlockerStatus } from './ab-test-blocker.service';
export { QuoteSelectionService, quoteSelectionService } from './quote-selection.service';
export { runSettingsUiService } from '../components/runSettings';

export async function initializeAllServices(): Promise<void> {
  logger.debug('[Services] Initializing all application services...');

  try {
    registerProbes();
    startProbeSampling();
    chatNavigation.start();
    networkResponseStore.initialize();
    abTestBlockerService.initialize();
    winterEffectsService.initialize();
    composerBridge.initialize();
    quoteSelectionService.initialize();
    typeAnywhereService.initialize();
    customSttService.initialize();
    systemInstructionsService.initialize();
    toolTurnOrchestrator.initialize();
    runSettingsUiService.initialize();

    logger.debug('[Services] All services initialized successfully');
  } catch (error) {
    logger.error('[Services] Error initializing services:', error);
    throw error;
  }
}

export async function cleanupAllServices(): Promise<void> {
  logger.debug('[Services] Cleaning up all application services...');

  try {
    runSettingsUiService.cleanup();
    toolTurnOrchestrator.cleanup();
    systemInstructionsService.cleanup();
    customSttService.cleanup();
    typeAnywhereService.cleanup();
    quoteSelectionService.cleanup();
    composerBridge.cleanup();
    winterEffectsService.cleanup();
    abTestBlockerService.cleanup();
    networkResponseStore.cleanup();
    chatNavigation.stop();
    stopProbeSampling();

    logger.debug('[Services] All services cleaned up successfully');
  } catch (error) {
    logger.error('[Services] Error cleaning up services:', error);
  }
}
