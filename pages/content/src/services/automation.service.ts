/**
 * Legacy AutomationService compatibility shim.
 *
 * Autonomous MCP tool execution, parallel batching, isolated user composer,
 * and automatic submission are now handled exclusively by `ToolTurnOrchestrator`
 * and `ComposerBridge`. This shim preserves exported symbols without registering
 * any conflicting DOM/event listeners.
 */

export interface AutomationState {
  autoInsert: boolean;
  autoSubmit: boolean;
  autoExecute: boolean;
  autoInsertDelay: number;
  autoSubmitDelay: number;
  autoExecuteDelay: number;
}

export interface ToolExecutionCompleteDetail {
  result: string;
  isFileAttachment?: boolean;
  fileName?: string;
  skipAutoInsertCheck?: boolean;
}

export class AutomationService {
  private static instance: AutomationService | null = null;

  public static getInstance(): AutomationService {
    if (!AutomationService.instance) {
      AutomationService.instance = new AutomationService();
    }
    return AutomationService.instance;
  }

  public initialize(): void {
    // No-op: superseded by ToolTurnOrchestrator + ComposerBridge
  }

  public cleanup(): void {
    // No-op
  }

  public async updateAutomationStateOnWindow(): Promise<void> {
    // No-op
  }
}

export const automationService = AutomationService.getInstance();

export async function initializeAutomationService(): Promise<void> {
  automationService.initialize();
}

export function cleanupAutomationService(): void {
  automationService.cleanup();
}
