/**
 * ToolTurnOrchestrator
 *
 * Turn-based, fully automatic, parallel MCP tool execution engine for Google AI Studio.
 *
 * Lifecycle:
 * 1. Snapshots pre-existing `ms-chat-turn` IDs on load and SPA navigation so historical
 *    tool calls in loaded chats never re-execute.
 * 2. Watches Google AI Studio's generation state (`composerBridge.isModelGenerating()`).
 * 3. When generation transitions from active -> idle and the latest non-thought Model
 *    turn finishes rendering:
 *    - Collects every completed `.function-block` card inside that turn (ignoring
 *      `.thought-activity-host` thought blocks and user turns).
 *    - If there are NO tool calls, flushes any queued user message via `composerBridge`.
 *    - If there ARE tool calls (and MCP is enabled):
 *      - Sorts them by numeric `call_id` ascending.
 *      - Executes ALL of them IN PARALLEL via `Promise.allSettled` calling `mcpClient.callTool`.
 *      - Updates each card's read-only status badge & collapsible results panel live.
 *      - Combines every result (and any `ERROR: ...`) in `call_id` order into ONE single
 *        `<function_result call_id="N">` message.
 *      - Auto-sends the combined message via `composerBridge.sendSystemMessage(...)` without
 *        ever touching the user's draft input.
 */

import { createLogger } from '@extension/shared/lib/logger';
import { mcpClient } from '../core/mcp-client';
import { useUIStore } from '../stores/ui.store';
import { composerBridge } from './composer-bridge';
import { networkResponseStore, type NetworkExtractedToolCall } from './network-response-store';
import { isNewChatToSavedPromptTransition, isSamePathname } from '../utils/aistudio-url';
import {
  processFunctionCalls,
  setCardExecutionState,
  setCardExecutionResult,
  type RenderedFunctionCallMeta,
} from '../render_prescript/src/index';

const logger = createLogger('ToolTurnOrchestrator');

interface CollectedToolCall {
  blockEl: HTMLElement | null;
  meta: RenderedFunctionCallMeta;
  domIndex: number;
  numericCallId: number;
}

interface DeferredCardResult {
  callId: string;
  functionName: string;
  ok: boolean;
  rawResult: any;
  durationMs: number;
}

interface SettledToolCall {
  callId: string;
  functionName: string;
  ok: boolean;
  output: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseNumericCallId(callId: string, fallback: number): number {
  const n = Number(callId);
  return Number.isFinite(n) ? n : fallback;
}

function extractRawResultText(result: any): string {
  if (typeof result === 'object' && result !== null) {
    if (Array.isArray(result.content)) {
      const textParts = result.content
        .filter((item: any) => item && item.type === 'text' && typeof item.text === 'string')
        .map((item: any) => item.text);
      if (textParts.length > 0) {
        return textParts.join('\n');
      }
    }
    try {
      return JSON.stringify(result, null, 2);
    } catch {
      return String(result);
    }
  }
  return String(result ?? '');
}

function formatToolError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  if (raw.includes('SERVER_UNAVAILABLE') || raw.includes('server unavailable')) {
    return 'MCP server is unavailable. Please check the server connection.';
  }
  return raw;
}

export class ToolTurnOrchestrator {
  private static instance: ToolTurnOrchestrator | null = null;

  private isInitialized = false;
  private processedTurnIds = new Set<string>();
  private pendingVirtualizedTurnId: string | null = null;
  private deferredCardResults = new Map<string, DeferredCardResult[]>();
  private wasGenerating = false;
  private isSettlingTurn = false;
  private awaitingGenerationUntil = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private observerThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private domObserver: MutationObserver | null = null;
  private lastUrl = '';
  private anchorTurnEl: HTMLElement | null = null;
  private navVerifyTimer: ReturnType<typeof setTimeout> | null = null;
  private reSnapshotTimer: ReturnType<typeof setTimeout> | null = null;

  private activeBatch: {
    turnId: string;
    cancelled: boolean;
    calls: CollectedToolCall[];
  } | null = null;

  private promptSubmittedHandler: ((ev: Event) => void) | null = null;

  static getInstance(): ToolTurnOrchestrator {
    if (!ToolTurnOrchestrator.instance) {
      ToolTurnOrchestrator.instance = new ToolTurnOrchestrator();
    }
    return ToolTurnOrchestrator.instance;
  }

  /**
   * True whenever tools are running OR we are in the settle/handoff window between
   * model generation ending and tool execution starting (or waiting for Gemini to
   * start generating after sending `<function_result>`).
   * Prevents any gap where a queued user message could cut into a tool-call loop.
   */
  public isRunningTools(): boolean {
    return (
      this.activeBatch !== null ||
      this.isSettlingTurn ||
      this.settleTimer !== null ||
      this.wasGenerating ||
      Date.now() < this.awaitingGenerationUntil
    );
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;
    this.lastUrl = window.location.href;

    composerBridge.setToolsRunningProvider(() => this.isRunningTools());
    composerBridge.setToolsCancelHandler(() => this.cancelActiveBatch());

    this.snapshotExistingTurns();

    this.promptSubmittedHandler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ isSystem?: boolean }>).detail;
      // Wait for AI Studio to transition Run -> Stop before treating idle as turn-complete
      this.awaitingGenerationUntil = Date.now() + (detail?.isSystem ? 8000 : 4000);
      if (this.settleTimer) {
        clearTimeout(this.settleTimer);
        this.settleTimer = null;
      }
      if (this.reSnapshotTimer) {
        clearTimeout(this.reSnapshotTimer);
        this.reSnapshotTimer = null;
      }
      composerBridge.syncRunButtonPresentation();
    };
    window.addEventListener('mcp:prompt-submitted', this.promptSubmittedHandler);

    this.domObserver = new MutationObserver(() => {
      if (this.observerThrottleTimer) return;
      this.observerThrottleTimer = setTimeout(() => {
        this.observerThrottleTimer = null;
        this.checkGenerationState();
      }, 80);
    });
    this.domObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    this.pollTimer = setInterval(() => {
      const currentUrl = window.location.href;
      if (currentUrl !== this.lastUrl) {
        const prevUrl = this.lastUrl;
        this.lastUrl = currentUrl;
        if (this.handleUrlChange(prevUrl, currentUrl)) {
          return;
        }
      }
      this.checkGenerationState();
    }, 250);

    logger.debug('ToolTurnOrchestrator initialized');
  }

  public cleanup(): void {
    this.cancelActiveBatch();
    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.observerThrottleTimer) {
      clearTimeout(this.observerThrottleTimer);
      this.observerThrottleTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.navVerifyTimer) {
      clearTimeout(this.navVerifyTimer);
      this.navVerifyTimer = null;
    }
    if (this.reSnapshotTimer) {
      clearTimeout(this.reSnapshotTimer);
      this.reSnapshotTimer = null;
    }
    this.anchorTurnEl = null;
    this.domObserver?.disconnect();
    this.domObserver = null;
    if (this.promptSubmittedHandler) {
      window.removeEventListener('mcp:prompt-submitted', this.promptSubmittedHandler);
      this.promptSubmittedHandler = null;
    }
    this.isInitialized = false;
  }

  public cancelActiveBatch(): void {
    if (this.activeBatch) {
      logger.debug(`Cancelling active tool batch for turn ${this.activeBatch.turnId}`);
      this.activeBatch.cancelled = true;
      for (const c of this.activeBatch.calls) {
        if (c.blockEl && c.blockEl.classList.contains('exec-running')) {
          setCardExecutionResult(c.blockEl, false, 'Cancelled by user');
        }
      }
      this.activeBatch = null;
    }
    this.awaitingGenerationUntil = 0;
    this.wasGenerating = false;
    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.observerThrottleTimer) {
      clearTimeout(this.observerThrottleTimer);
      this.observerThrottleTimer = null;
    }
    composerBridge.syncRunButtonPresentation();
  }

  /**
   * Returns true if this was an immediate navigation reset and the current tick
   * should return early; returns false for same-chat in-place URL updates (such as
   * Google Drive autosaving `/prompts/new_chat` -> `/prompts/<id>`).
   */
  private handleUrlChange(prevUrl: string, currentUrl: string): boolean {
    if (isSamePathname(prevUrl, currentUrl)) {
      return false;
    }

    const currentAnchor =
      this.anchorTurnEl && document.contains(this.anchorTurnEl)
        ? this.anchorTurnEl
        : document.querySelector<HTMLElement>('ms-chat-turn');

    if (
      isNewChatToSavedPromptTransition(prevUrl, currentUrl) &&
      (currentAnchor || this.isRunningTools() || composerBridge.isModelGenerating())
    ) {
      logger.debug(
        `Detected new_chat -> saved prompt URL transition (${prevUrl} -> ${currentUrl}); preserving active conversation`,
      );
      if (this.navVerifyTimer) clearTimeout(this.navVerifyTimer);
      this.navVerifyTimer = setTimeout(() => {
        this.navVerifyTimer = null;
        if (currentAnchor && !document.contains(currentAnchor)) {
          logger.debug('Previous anchor turn unmounted after new_chat transition — treating as real navigation');
          this.handleNavigation();
        }
      }, 600);
      return false;
    }

    this.handleNavigation();
    return true;
  }

  private handleNavigation(): void {
    logger.debug('Detected URL navigation — resetting orchestrator state and snapshotting turns');
    this.cancelActiveBatch();
    this.pendingVirtualizedTurnId = null;
    this.deferredCardResults.clear();
    this.wasGenerating = false;
    this.anchorTurnEl = null;
    if (this.navVerifyTimer) {
      clearTimeout(this.navVerifyTimer);
      this.navVerifyTimer = null;
    }
    if (this.reSnapshotTimer) {
      clearTimeout(this.reSnapshotTimer);
      this.reSnapshotTimer = null;
    }
    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.observerThrottleTimer) {
      clearTimeout(this.observerThrottleTimer);
      this.observerThrottleTimer = null;
    }
    this.processedTurnIds.clear();
    this.snapshotExistingTurns();
    // Re-snapshot shortly after Angular finishes hydrating a loaded chat
    this.reSnapshotTimer = setTimeout(() => {
      this.reSnapshotTimer = null;
      if (!this.isRunningTools() && !composerBridge.isModelGenerating()) {
        this.snapshotExistingTurns();
      }
    }, 1200);
  }

  private snapshotExistingTurns(): void {
    const turns = document.querySelectorAll<HTMLElement>('ms-chat-turn');
    turns.forEach((turn, idx) => {
      const key = turn.id || `snapshot-${idx}`;
      this.processedTurnIds.add(key);
    });
    if (turns.length > 0 && (!this.anchorTurnEl || !document.contains(this.anchorTurnEl))) {
      this.anchorTurnEl = turns[0];
    }
    logger.debug(`Snapshotted ${turns.length} pre-existing turns`);
  }

  private checkGenerationState(): void {
    if (!this.anchorTurnEl || !document.contains(this.anchorTurnEl)) {
      this.anchorTurnEl = document.querySelector<HTMLElement>('ms-chat-turn');
    }

    const generating = composerBridge.isModelGenerating();

    if (this.deferredCardResults.size > 0) {
      this.reconcileDeferredCardResults();
    }

    if (generating) {
      this.wasGenerating = true;
      this.awaitingGenerationUntil = 0;
      if (this.pendingVirtualizedTurnId) {
        this.pendingVirtualizedTurnId = null;
      }
      if (this.settleTimer) {
        clearTimeout(this.settleTimer);
        this.settleTimer = null;
      }
      composerBridge.syncRunButtonPresentation();
      return;
    }

    // While waiting for AI Studio to kick off generation after a prompt/tool-result submit,
    // do not prematurely trigger turn-completion or queue flush.
    if (Date.now() < this.awaitingGenerationUntil) {
      composerBridge.syncRunButtonPresentation();
      return;
    }

    // If a completed model turn was off-screen (virtualized) when generation ended,
    // pick it up automatically the moment its `.turn-content` mounts into the DOM.
    if (this.pendingVirtualizedTurnId && !this.activeBatch && !this.isSettlingTurn) {
      const pendingTurn =
        document.getElementById(this.pendingVirtualizedTurnId) || this.getLatestNonThoughtTurn();
      if (pendingTurn && this.isModelTurn(pendingTurn) && this.isTurnContentMounted(pendingTurn)) {
        logger.debug(`Virtualized turn ${this.pendingVirtualizedTurnId} mounted — resuming completion check`);
        this.pendingVirtualizedTurnId = null;
        void this.onModelTurnCompleted();
        return;
      }
    }

    if (this.wasGenerating && !generating && !this.settleTimer && !this.isSettlingTurn) {
      this.settleTimer = setTimeout(() => {
        this.settleTimer = null;
        if (composerBridge.isModelGenerating()) {
          // Still generating — keep waiting
          return;
        }
        this.wasGenerating = false;
        void this.onModelTurnCompleted();
      }, 380);
    }

    composerBridge.syncRunButtonPresentation();
  }

  private getLatestNonThoughtTurn(): HTMLElement | null {
    const turns = Array.from(document.querySelectorAll<HTMLElement>('ms-chat-turn')).filter(
      t => !t.classList.contains('thought-activity-host'),
    );
    return turns.length > 0 ? turns[turns.length - 1] : null;
  }

  private isModelTurn(turn: HTMLElement): boolean {
    return Boolean(turn.querySelector('[data-turn-role="Model"]'));
  }

  /**
   * AI Studio virtualizes off-screen `<ms-chat-turn>` nodes by emptying `.turn-content`
   * to `<!---->`. Returns false until Angular mounts the real response content into DOM.
   */
  private isTurnContentMounted(turn: HTMLElement): boolean {
    const content = turn.querySelector('.turn-content');
    if (!content) return false;
    if (content.querySelector('ms-prompt-chunk, ms-code-block, .function-block, pre')) {
      return true;
    }
    return content.children.length > 0 && (content.textContent || '').trim().length > 0;
  }

  private async waitForTurnRenderSettle(turn: HTMLElement): Promise<void> {
    // Force renderer to pick up any completed jsonl blocks immediately
    try {
      processFunctionCalls();
    } catch (err) {
      logger.debug('processFunctionCalls warning:', err);
    }

    const start = Date.now();
    while (Date.now() - start < 1600) {
      const stillLoading = turn.querySelector('.function-block.function-loading');
      if (!stillLoading) break;
      await sleep(80);
      try {
        processFunctionCalls();
      } catch {
        /* ignore */
      }
    }
  }

  private collectToolCallsFromTurn(turn: HTMLElement): CollectedToolCall[] {
    const blocks = Array.from(turn.querySelectorAll<HTMLElement>('.function-block')).filter(block => {
      if (block.classList.contains('system-message-container')) return false;
      if (block.classList.contains('function-result-container')) return false;
      if (block.closest('[data-turn-role="User"]')) return false;
      if (block.closest('.thought-activity-host')) return false;
      return Boolean(block._mcpCallMeta && block._mcpCallMeta.functionName);
    });

    const collected: CollectedToolCall[] = blocks.map((blockEl, domIndex) => {
      const meta = blockEl._mcpCallMeta!;
      return {
        blockEl,
        meta,
        domIndex,
        numericCallId: parseNumericCallId(meta.callId, 100000 + domIndex),
      };
    });

    collected.sort((a, b) => {
      if (a.numericCallId !== b.numericCallId) return a.numericCallId - b.numericCallId;
      return a.domIndex - b.domIndex;
    });

    return collected;
  }

  private buildCallsFromNetwork(netCalls: NetworkExtractedToolCall[]): CollectedToolCall[] {
    const collected: CollectedToolCall[] = netCalls.map((nc, idx) => ({
      blockEl: null,
      meta: {
        functionName: nc.functionName,
        callId: nc.callId,
        params: nc.params,
        contentSignature: `${nc.functionName}:${nc.callId}`,
        rawContent: nc.rawSegment,
      },
      domIndex: idx,
      numericCallId: parseNumericCallId(nc.callId, 100000 + idx),
    }));

    collected.sort((a, b) => {
      if (a.numericCallId !== b.numericCallId) return a.numericCallId - b.numericCallId;
      return a.domIndex - b.domIndex;
    });

    return collected;
  }

  /**
   * When a turn ran in the background while virtualized off-screen, apply its
   * saved status badges & results once the user scrolls down and the cards mount.
   */
  private reconcileDeferredCardResults(): void {
    for (const [turnId, results] of Array.from(this.deferredCardResults.entries())) {
      const turnEl = document.getElementById(turnId);
      if (!turnEl || !this.isTurnContentMounted(turnEl)) continue;

      try {
        processFunctionCalls();
      } catch {
        /* ignore */
      }

      const blocks = Array.from(turnEl.querySelectorAll<HTMLElement>('.function-block')).filter(
        b => !b.classList.contains('system-message-container') && !b.classList.contains('function-result-container'),
      );
      if (blocks.length === 0) continue;

      let matched = 0;
      for (const res of results) {
        const card = blocks.find(
          b => b.dataset.mcpFunctionName === res.functionName && b.dataset.mcpCallId === res.callId,
        );
        if (card) {
          setCardExecutionResult(card, res.ok, res.rawResult, res.durationMs);
          matched += 1;
        }
      }

      if (matched > 0) {
        this.deferredCardResults.delete(turnId);
      }
    }
  }

  private async onModelTurnCompleted(): Promise<void> {
    if (this.activeBatch || this.isSettlingTurn) {
      logger.debug('Skipping turn completion check — already settling or running a tool batch');
      return;
    }

    this.isSettlingTurn = true;
    try {
      const lastTurn = this.getLatestNonThoughtTurn();
      if (!lastTurn || !this.isModelTurn(lastTurn)) {
        // Never flush queued user messages when the latest turn is still a User turn
        // (e.g. a `<function_result>` waiting for Gemini's next turn).
        logger.debug('Latest turn is not a non-thought Model turn; skipping queue flush');
        this.isSettlingTurn = false;
        composerBridge.syncRunButtonPresentation();
        return;
      }

      const turnId = lastTurn.id || `turn-anon-${Date.now()}`;
      if (this.processedTurnIds.has(turnId)) {
        logger.debug(`Turn ${turnId} already processed; skipping queue flush`);
        this.isSettlingTurn = false;
        composerBridge.syncRunButtonPresentation();
        return;
      }

      // If the user scrolled far up in a long chat, AI Studio's virtual scroll may leave
      // the new model turn's `.turn-content` unmounted (`<!---->`).
      if (!this.isTurnContentMounted(lastTurn)) {
        const captured = networkResponseStore.getRecentCaptured(20000);
        if (captured && captured.extractedText.length > 0) {
          const mcpEnabled = useUIStore.getState().mcpEnabled;
          this.processedTurnIds.add(turnId);
          if (!mcpEnabled || captured.toolCalls.length === 0) {
            logger.debug(
              `Virtualized turn ${turnId} resolved via network tap with ${captured.toolCalls.length} tool call(s); flushing queue`,
            );
            this.isSettlingTurn = false;
            this.awaitingGenerationUntil = 0;
            this.wasGenerating = false;
            composerBridge.syncRunButtonPresentation();
            await composerBridge.flushQueueIfIdle();
            return;
          }
          logger.debug(
            `Virtualized turn ${turnId} executing ${captured.toolCalls.length} tool call(s) in background via network tap`,
          );
          const netCalls = this.buildCallsFromNetwork(captured.toolCalls);
          this.isSettlingTurn = false;
          await this.executeTurnBatch(turnId, netCalls);
          return;
        }

        // Fallback if network tap had no payload: defer until user scrolls down (never drop the turn!)
        logger.debug(`Turn ${turnId} content is currently virtualized (off-screen); deferring until mounted`);
        this.pendingVirtualizedTurnId = turnId;
        this.awaitingGenerationUntil = 0;
        this.isSettlingTurn = false;
        composerBridge.syncRunButtonPresentation();
        return;
      }

      await this.waitForTurnRenderSettle(lastTurn);

      // Re-check if user stopped or started a new generation while settling
      if (composerBridge.isModelGenerating()) {
        this.isSettlingTurn = false;
        return;
      }

      const calls = this.collectToolCallsFromTurn(lastTurn);
      this.processedTurnIds.add(turnId);

      const mcpEnabled = useUIStore.getState().mcpEnabled;
      if (!mcpEnabled || calls.length === 0) {
        logger.debug(
          `Turn ${turnId} finished with ${calls.length} tool call(s) (mcpEnabled=${mcpEnabled}); flushing user queue`,
        );
        this.isSettlingTurn = false;
        this.awaitingGenerationUntil = 0;
        this.wasGenerating = false;
        composerBridge.syncRunButtonPresentation();
        await composerBridge.flushQueueIfIdle();
        return;
      }

      this.isSettlingTurn = false;
      await this.executeTurnBatch(turnId, calls);
    } finally {
      this.isSettlingTurn = false;
      composerBridge.syncRunButtonPresentation();
    }
  }

  private async executeTurnBatch(turnId: string, calls: CollectedToolCall[]): Promise<void> {
    const batch = { turnId, cancelled: false, calls };
    this.activeBatch = batch;
    composerBridge.syncRunButtonPresentation();

    const total = calls.length;
    const deferredForTurn: DeferredCardResult[] = [];

    logger.debug(
      `Executing ${total} tool call(s) in parallel for turn ${turnId}:`,
      calls.map(c => `${c.meta.functionName}#${c.meta.callId}`),
    );

    calls.forEach(c => {
      if (c.blockEl) setCardExecutionState(c.blockEl, 'running');
    });

    if (!mcpClient || !mcpClient.isReady()) {
      const errMsg = 'MCP client is not connected. Please connect to your MCP server.';
      calls.forEach(c => {
        if (c.blockEl) setCardExecutionResult(c.blockEl, false, errMsg);
      });
      this.activeBatch = null;
      composerBridge.syncRunButtonPresentation();
      return;
    }

    const settledPromises = calls.map(async (call): Promise<SettledToolCall> => {
      const t0 = performance.now();
      try {
        const result = await mcpClient.callTool(call.meta.functionName, call.meta.params);
        const durationMs = performance.now() - t0;
        const rawText = extractRawResultText(result);
        if (!batch.cancelled) {
          if (call.blockEl && document.contains(call.blockEl)) {
            setCardExecutionResult(call.blockEl, true, result, durationMs);
          } else {
            deferredForTurn.push({
              callId: call.meta.callId,
              functionName: call.meta.functionName,
              ok: true,
              rawResult: result,
              durationMs,
            });
          }
        }
        return {
          callId: call.meta.callId,
          functionName: call.meta.functionName,
          ok: true,
          output: rawText,
        };
      } catch (err) {
        const durationMs = performance.now() - t0;
        const errorMsg = formatToolError(err);
        if (!batch.cancelled) {
          if (call.blockEl && document.contains(call.blockEl)) {
            setCardExecutionResult(call.blockEl, false, errorMsg, durationMs);
          } else {
            deferredForTurn.push({
              callId: call.meta.callId,
              functionName: call.meta.functionName,
              ok: false,
              rawResult: errorMsg,
              durationMs,
            });
          }
        }
        return {
          callId: call.meta.callId,
          functionName: call.meta.functionName,
          ok: false,
          output: `ERROR: ${errorMsg}`,
        };
      }
    });

    const settled = await Promise.allSettled(settledPromises);

    if (deferredForTurn.length > 0) {
      this.deferredCardResults.set(turnId, deferredForTurn);
      this.reconcileDeferredCardResults();
    }

    if (batch.cancelled) {
      logger.debug(`Tool batch for turn ${turnId} was cancelled — not sending results`);
      composerBridge.syncRunButtonPresentation();
      return;
    }

    const orderedResults: SettledToolCall[] = settled.map((item, idx) => {
      if (item.status === 'fulfilled') {
        return item.value;
      }
      const fallbackCall = calls[idx];
      return {
        callId: fallbackCall.meta.callId,
        functionName: fallbackCall.meta.functionName,
        ok: false,
        output: `ERROR: ${formatToolError(item.reason)}`,
      };
    });

    const combinedMessage = orderedResults
      .map(r => `<function_result call_id="${r.callId}">\n${r.output}\n</function_result>`)
      .join('\n\n');

    // Hold busy state across the handoff until Gemini starts generating the follow-up turn
    this.awaitingGenerationUntil = Date.now() + 8000;
    this.activeBatch = null;
    composerBridge.syncRunButtonPresentation();

    const sent = await composerBridge.sendSystemMessage(combinedMessage);

    if (!sent) {
      this.awaitingGenerationUntil = 0;
      composerBridge.syncRunButtonPresentation();
      logger.error(`Failed to auto-send combined tool results for turn ${turnId}`);
    } else {
      // Refresh handoff window after send completes so queued messages never race ahead of Gemini
      this.awaitingGenerationUntil = Date.now() + 8000;
      composerBridge.syncRunButtonPresentation();
      logger.debug(`Auto-sent combined tool results (${orderedResults.length} call(s)) for turn ${turnId}`);
    }
  }
}

export const toolTurnOrchestrator = ToolTurnOrchestrator.getInstance();
