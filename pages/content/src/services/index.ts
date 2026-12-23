import { systemInstructionsService } from './system-instructions.service';
import { composerBridge } from './composer-bridge';
import { toolTurnOrchestrator } from './tool-turn-orchestrator';
import { networkResponseStore } from './network-response-store';
import { customSttService } from './custom-stt.service';
import { abTestBlockerService } from './ab-test-blocker.service';
import { quoteSelectionService } from './quote-selection.service';
import { typeAnywhereService } from './type-anywhere.service';
import { winterEffectsService } from './winter-effects.service';
import { messageButtonsService } from './message-buttons.service';
import { runSettingsUiService } from '../components/runSettings/RunSettingsInjector';
import { chatNavigation } from '../aistudio/navigation';
import { registerProbes, startProbeSampling } from '../aistudio/probes';

/** Starts everything once per page. */
export function initializeAllServices(): void {
  registerProbes();
  startProbeSampling();
  chatNavigation.start();
  networkResponseStore.initialize();
  abTestBlockerService.initialize();
  winterEffectsService.initialize();
  messageButtonsService.initialize();
  composerBridge.initialize();
  quoteSelectionService.initialize();
  typeAnywhereService.initialize();
  customSttService.initialize();
  systemInstructionsService.initialize();
  toolTurnOrchestrator.initialize();
  runSettingsUiService.initialize();
}
