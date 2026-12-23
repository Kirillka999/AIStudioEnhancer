/**
 * ToolTurnOrchestrator
 *
 * Turn-based, fully automatic, parallel MCP tool execution engine for Google AI Studio.
 *
 * Lifecycle:
 * 1. Snapshots pre-existing `ms-chat-turn` IDs on load and SPA navigation so historical
 *    tool calls in loaded chats never re-execute.
 * 2. Follows each reply by its GenerateContent request (`networkResponseStore`) and AI Studio's Run/Stop button.
 * 3. When the request has ended and AI Studio is idle, for the latest non-thought Model turn:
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
import { useConnectionStore } from '../stores/connection.store';
import { composerBridge, type TurnIssue } from './composer-bridge';
import {
  networkResponseStore,
  type CapturedGenerateResponse,
  type NetworkExtractedToolCall,
} from './network-response-store';
import { mergeToolCalls } from './merge-tool-calls';
import {
  getChatTurns,
  getEnclosingTurn,
  getLatestNonThoughtTurn,
  getTurnRole,
  isInThoughtTurn,
  isInUserTurn,
  isTurnContentMounted,
} from '../aistudio/dom';
import { chatNavigation } from '../aistudio/navigation';
import { health } from '../aistudio/health';
import {
  processFunctionCalls,
  setCardExecutionState,
  setCardExecutionResult,
  setCardInterrupted,
  type RenderedFunctionCallMeta,
} from '../render_prescript/src/index';
import { findUnreadableParameter } from '../render_prescript/src/parser/jsonFunctionParser';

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

/**
 * True if the call certainly never reached the server, so running it again is safe. An `MCP error` is the
 * answer to a request that was sent: the tool may have run, even if the text mentions a lost connection.
 */
const didNotReachServer = (error: string): boolean =>
  /not connected to (?:mcp|any mcp) server|networkerror|failed to fetch/i.test(error) && !error.includes('MCP error ');

/**
 * Unattended operation: a stalled turn retries by itself. Tools that could not reach the MCP server
 * re-run as soon as the connection is back (the background script reconnects every ~15s); undelivered
 * results are re-sent periodically. The issue row stays visible meanwhile so the user can see why.
 */
const AUTO_RETRY_CHECK_MS = 3000;
const AUTO_RESEND_MS = 20000;
/** Re-run cadence while the server claims to be connected but calls still cannot reach it. */
const RETRY_WHILE_CONNECTED_MS = 15_000;

const SEND_ATTEMPTS = 3;
const SEND_RETRY_DELAY_MS = 1500;
/** Upper bound for a reply to start after a send, for when no request was observed. */
const REPLY_START_TIMEOUT_MS = 8000;
/** How long a complete response may wait for AI Studio to add its turn to the page. */
const TURN_RENDER_TIMEOUT_MS = 5000;
const TOOL_TURN_RENDER_TIMEOUT_MS = 10 * 60_000;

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

/** Tool-call cards of a turn, in order (result cards share the same base class). */
function getCallCards(turn: HTMLElement): HTMLElement[] {
  return Array.from(turn.querySelectorAll<HTMLElement>('.function-block:not(.function-result-container)'));
}

export class ToolTurnOrchestrator {
  private static instance: ToolTurnOrchestrator | null = null;

  private isInitialized = false;
  private processedTurnIds = new Set<string>();
  private pendingVirtualizedTurnId: string | null = null;
  private deferredCardResults = new Map<string, DeferredCardResult[]>();
  private wasGenerating = false;
  /** The user pressed Stop on the current reply: its tool calls must not run. */
  private isStoppedByUser = false;
  /** When the prompt that produced the turn currently being generated was submitted. */
  private lastPromptSubmittedAt = 0;
  /** True while tool results are being sent (including the pauses between retries). */
  private isDeliveringResults = false;
  /** Batch whose results are being delivered; cancelling it stops further send retries. */
  private deliveringBatch: { cancelled: boolean } | null = null;
  private autoRetryTimer: ReturnType<typeof setInterval> | null = null;
  /** turnId -> when its tool calls first failed to reach the MCP server (for the wait deadline). */
  private serverWaitSince = new Map<string, number>();
  private isSettlingTurn = false;
  /** The last reply, which AI Studio may still be typing out, and how many calls it started and completed. */
  private typedReply: { turnId: string; startedCalls: number; completeCalls: number } | null = null;
  private awaitingGenerationUntil = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private observerThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private domObserver: MutationObserver | null = null;
  private navigationUnsubscribers: Array<() => void> = [];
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
      this.isDeliveringResults ||
      this.isSettlingTurn ||
      this.settleTimer !== null ||
      this.wasGenerating ||
      Date.now() < this.awaitingGenerationUntil
    );
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;
    this.navigationUnsubscribers = [
      chatNavigation.addBusyProvider(() => this.isRunningTools() || composerBridge.isModelGenerating()),
      chatNavigation.onChatChange(() => this.handleNavigation()),
      networkResponseStore.onRequestChange(() => this.handleRequestChange()),
    ];

    composerBridge.setToolsRunningProvider(() => this.isRunningTools());
    composerBridge.setStopHandler(() => {
      if (composerBridge.isModelGenerating()) {
        this.isStoppedByUser = true; // AI Studio ends the reply itself, see onModelTurnCompleted
        return;
      }
      this.cancelActiveBatch();
      void composerBridge.flushQueueIfIdle();
    });

    this.snapshotExistingTurns();

    this.promptSubmittedHandler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ isSystem?: boolean; submittedAt?: number }>).detail;
      this.lastPromptSubmittedAt = detail?.submittedAt ?? Date.now();
      this.isStoppedByUser = false;
      // Any successful submit (tool results or a new user message) supersedes a pending issue.
      composerBridge.clearTurnIssue();
      // Normally the request has started by now. If not (or the response tap is broken), stay busy until it does.
      if (!networkResponseStore.hasRequestStartedSince(this.lastPromptSubmittedAt)) {
        this.awaitingGenerationUntil = Date.now() + REPLY_START_TIMEOUT_MS;
      }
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
      // React to a chat switch (reset + snapshot) before looking at the new chat's turns.
      if (chatNavigation.check()) return;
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
    if (this.reSnapshotTimer) {
      clearTimeout(this.reSnapshotTimer);
      this.reSnapshotTimer = null;
    }
    this.navigationUnsubscribers.forEach(fn => fn());
    this.navigationUnsubscribers = [];
    this.stopAutoRetry();
    this.domObserver?.disconnect();
    this.domObserver = null;
    if (this.promptSubmittedHandler) {
      window.removeEventListener('mcp:prompt-submitted', this.promptSubmittedHandler);
      this.promptSubmittedHandler = null;
    }
    this.isInitialized = false;
  }

  public cancelActiveBatch(): void {
    if (this.deliveringBatch) {
      this.deliveringBatch.cancelled = true;
      this.deliveringBatch = null;
    }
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

  private handleNavigation(): void {
    // Responses to requests of the previous chat must not be taken for replies in this one.
    this.lastPromptSubmittedAt = Date.now();
    this.isStoppedByUser = false;
    this.typedReply = null;
    logger.debug('Detected URL navigation — resetting orchestrator state and snapshotting turns');
    this.cancelActiveBatch();
    composerBridge.clearTurnIssue();
    this.stopAutoRetry();
    this.serverWaitSince.clear();
    this.pendingVirtualizedTurnId = null;
    this.deferredCardResults.clear();
    this.wasGenerating = false;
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
    const turns = getChatTurns();
    turns.forEach((turn, idx) => {
      const key = turn.id || `snapshot-${idx}`;
      this.processedTurnIds.add(key);
    });
    logger.debug(`Snapshotted ${turns.length} pre-existing turns`);
  }

  private isReplyInFlight(): boolean {
    return networkResponseStore.isRequestInFlightSince(this.lastPromptSubmittedAt);
  }

  private markReplyStarted(): void {
    this.wasGenerating = true;
    this.awaitingGenerationUntil = 0;
    this.pendingVirtualizedTurnId = null;
    this.typedReply = null;
    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  /** The tap reports every request, so a reply too quick for the button to be seen changing is not missed. */
  private handleRequestChange(): void {
    if (this.isReplyInFlight()) this.markReplyStarted();
    this.checkGenerationState();
  }

  /** Cards whose reply ended before their call did: stop showing them as loading. */
  private markInterruptedCards(): void {
    document.querySelectorAll<HTMLElement>('.function-block.function-loading').forEach(card => {
      const turn = getEnclosingTurn(card);
      const reply = this.typedReply;
      if (turn && reply && turn.id === reply.turnId) {
        // The page may still be typing this reply out: only the call it was cut off in will never complete.
        const cards = getCallCards(turn);
        const isCutOff =
          reply.startedCalls > reply.completeCalls &&
          cards.length === reply.startedCalls &&
          cards[cards.length - 1] === card;
        if (!isCutOff) return;
      }
      setCardInterrupted(card);
    });
  }

  private checkGenerationState(): void {
    const generating = composerBridge.isModelGenerating();

    if (this.deferredCardResults.size > 0) {
      this.reconcileDeferredCardResults();
    }

    if (generating) {
      this.markReplyStarted();
      composerBridge.syncRunButtonPresentation();
      return;
    }

    // The button can lag behind the request, and a send is finished before its reply is looked at.
    if (this.isReplyInFlight() || composerBridge.isSendingMessage()) {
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
      const pendingTurn = document.getElementById(this.pendingVirtualizedTurnId) || getLatestNonThoughtTurn();
      if (pendingTurn && this.isModelTurn(pendingTurn) && isTurnContentMounted(pendingTurn)) {
        logger.debug(`Virtualized turn ${this.pendingVirtualizedTurnId} mounted — resuming completion check`);
        this.pendingVirtualizedTurnId = null;
        void this.onModelTurnCompleted();
        return;
      }
    }

    if (!this.wasGenerating && !this.isSettlingTurn) this.markInterruptedCards();

    if (this.wasGenerating && !this.settleTimer && !this.isSettlingTurn) {
      if (networkResponseStore.hasRequestStartedSince(this.lastPromptSubmittedAt)) {
        // The request is known to have ended, and AI Studio is idle again.
        this.wasGenerating = false;
        void this.onModelTurnCompleted();
        return;
      }
      // Only the button to go by: make sure it is not just flickering.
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

  private isModelTurn(turn: HTMLElement): boolean {
    return getTurnRole(turn) === 'Model';
  }

  /** Used when the network capture is missing or incomplete: give cards that are still streaming a moment to complete. */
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
    const blocks = getCallCards(turn).filter(block => {
      if (isInUserTurn(block)) return false;
      if (isInThoughtTurn(block)) return false;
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
      if (!turnEl || !isTurnContentMounted(turnEl)) continue;

      try {
        processFunctionCalls();
      } catch {
        /* ignore */
      }

      const blocks = getCallCards(turnEl);
      if (blocks.length === 0) continue;

      // Cards may appear one by one while the reply is still being typed out: keep the rest for later.
      const remaining = results.filter(res => {
        const card = blocks.find(
          b => b.dataset.mcpFunctionName === res.functionName && b.dataset.mcpCallId === res.callId,
        );
        if (card) setCardExecutionResult(card, res.ok, res.rawResult, res.durationMs);
        return !card;
      });

      if (remaining.length === 0) this.deferredCardResults.delete(turnId);
      else this.deferredCardResults.set(turnId, remaining);
    }
  }

  private async onModelTurnCompleted(): Promise<void> {
    if (this.activeBatch || this.isSettlingTurn) {
      logger.debug('Skipping turn completion check — already settling or running a tool batch');
      return;
    }

    this.isSettlingTurn = true;
    try {
      // The reply may have ended because the user left its chat: its tools must not run then.
      if (chatNavigation.check()) return;
      const isSameChat = chatNavigation.trackCurrentChat();

      const lastTurn = getLatestNonThoughtTurn();
      if (this.isStoppedByUser) {
        this.isStoppedByUser = false;
        networkResponseStore.takeCapturedSince(this.lastPromptSubmittedAt);
        if (lastTurn) {
          this.processedTurnIds.add(lastTurn.id);
          this.collectToolCallsFromTurn(lastTurn).forEach(c =>
            setCardExecutionResult(c.blockEl!, false, 'Cancelled by user'),
          );
        }
        await this.finishWithoutTools();
        return;
      }
      if (!lastTurn || !this.isModelTurn(lastTurn)) {
        const captured = networkResponseStore.peekCapturedSince(this.lastPromptSubmittedAt);
        // Tool calls are worth a long wait: in a hidden tab a long thought block is typed out very slowly.
        const isUserTurnLatest = !lastTurn || getTurnRole(lastTurn) === 'User';
        const waitMs =
          captured?.toolCalls.length && isUserTurnLatest ? TOOL_TURN_RENDER_TIMEOUT_MS : TURN_RENDER_TIMEOUT_MS;
        if (captured?.extractedText && Date.now() - captured.ts < waitMs) {
          this.wasGenerating = true; // the reply is here but its turn is not on the page yet: check again
          return;
        }
        // Never flush queued user messages when the latest turn is still a User turn
        // (e.g. a `<function_result>` waiting for Gemini's next turn).
        logger.debug('Latest turn is not a non-thought Model turn; skipping queue flush');
        this.isSettlingTurn = false;
        composerBridge.syncRunButtonPresentation();
        return;
      }

      const turnId = lastTurn.id || `turn-anon-${Date.now()}`;
      if (this.processedTurnIds.has(turnId)) {
        networkResponseStore.takeCapturedSince(this.lastPromptSubmittedAt); // must not be taken for a later turn's
        logger.debug(`Turn ${turnId} already processed; skipping queue flush`);
        this.isSettlingTurn = false;
        composerBridge.syncRunButtonPresentation();
        return;
      }

      // If the user scrolled far up in a long chat, AI Studio's virtual scroll may leave
      // the new model turn's `.turn-content` unmounted (`<!---->`).
      if (!isTurnContentMounted(lastTurn)) {
        // Only a response that completed after the last submit can belong to this turn.
        const captured = networkResponseStore.takeCapturedSince(this.lastPromptSubmittedAt);
        if (captured && captured.extractedText.length > 0) {
          const mcpEnabled = useUIStore.getState().mcpEnabled;
          this.processedTurnIds.add(turnId);
          if (!mcpEnabled || captured.toolCalls.length === 0) {
            logger.debug(
              `Virtualized turn ${turnId} resolved via network tap with ${captured.toolCalls.length} tool call(s); flushing queue`,
            );
            await this.finishWithoutTools();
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

      // Consumed even if unused, so a later turn can never pick up this turn's response.
      const captured = networkResponseStore.takeCapturedSince(this.lastPromptSubmittedAt);
      this.typedReply = captured && {
        turnId,
        startedCalls: captured.startedCallCount,
        completeCalls: captured.toolCalls.length,
      };
      // The capture is complete, so there is no need to wait for AI Studio's typing animation: calls whose
      // cards are not rendered yet run from it, and the cards get their results once they appear.
      // Only a call that could not be read from the capture needs its card.
      if (captured && captured.toolCalls.length >= captured.startedCallCount) processFunctionCalls();
      else await this.waitForTurnRenderSettle(lastTurn);
      if (!isSameChat()) return;

      // Re-check if user stopped or started a new generation while settling
      if (composerBridge.isModelGenerating()) {
        this.isSettlingTurn = false;
        return;
      }

      const domCalls = this.collectToolCallsFromTurn(lastTurn);
      this.checkResponseTap(lastTurn, domCalls.length, captured);
      const calls = mergeToolCalls(domCalls, this.buildCallsFromNetwork(captured?.toolCalls ?? []));
      this.processedTurnIds.add(turnId);

      const mcpEnabled = useUIStore.getState().mcpEnabled;
      if (!mcpEnabled || calls.length === 0) {
        logger.debug(
          `Turn ${turnId} finished with ${calls.length} tool call(s) (mcpEnabled=${mcpEnabled}); flushing user queue`,
        );
        await this.finishWithoutTools();
        return;
      }

      this.isSettlingTurn = false;
      await this.executeTurnBatch(turnId, calls);
    } finally {
      this.isSettlingTurn = false;
      composerBridge.syncRunButtonPresentation();
    }
  }

  /** No tools to run after this reply: hand over to the user's queued messages. */
  private async finishWithoutTools(): Promise<void> {
    this.isSettlingTurn = false;
    this.awaitingGenerationUntil = 0;
    this.wasGenerating = false;
    composerBridge.syncRunButtonPresentation();
    await composerBridge.flushQueueIfIdle();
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

    // `isReady()` only means the client object is initialized; the connection itself is tracked in the store.
    if (!mcpClient || !mcpClient.isReady() || useConnectionStore.getState().status !== 'connected') {
      this.activeBatch = null;
      composerBridge.syncRunButtonPresentation();
      logger.warn(`MCP not connected — ${total} tool call(s) for turn ${turnId} were not run`);
      this.waitForMcpServer(turnId, calls, 'MCP server is not connected');
      return;
    }

    const settledPromises = calls.map(async (call): Promise<SettledToolCall> => {
      const { callId, functionName, params, rawContent } = call.meta;
      const t0 = performance.now();
      const showOnCard = (ok: boolean, rawResult: any) => {
        if (batch.cancelled) return;
        const durationMs = performance.now() - t0;
        if (call.blockEl && document.contains(call.blockEl)) {
          setCardExecutionResult(call.blockEl, ok, rawResult, durationMs);
        } else {
          deferredForTurn.push({ callId, functionName, ok, rawResult, durationMs });
        }
      };
      try {
        const unreadable = findUnreadableParameter(rawContent);
        if (unreadable) {
          throw new Error(
            `The value of "${unreadable}" is not valid JSON (probably an unescaped quote). The tool did not run.`,
          );
        }
        const result = await mcpClient.callTool(functionName, params);
        const output = extractRawResultText(result);
        // A tool that ran and failed answers with a normal result marked `isError`.
        if (result?.isError === true) showOnCard(false, output);
        else showOnCard(true, result);
        return { callId, functionName, ok: true, output };
      } catch (err) {
        const errorMsg = formatToolError(err);
        showOnCard(false, errorMsg);
        return { callId, functionName, ok: false, output: `ERROR: ${errorMsg}` };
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

    const failureText = (item: PromiseSettledResult<SettledToolCall>): string | null =>
      item.status === 'rejected' ? formatToolError(item.reason) : item.value.ok ? null : item.value.output;
    const allUnreachable = settled.every(item => {
      const text = failureText(item);
      return text !== null && didNotReachServer(text);
    });
    if (allUnreachable) {
      logger.warn(`MCP server unreachable — ${total} tool call(s) for turn ${turnId} did not run`);
      this.activeBatch = null;
      composerBridge.syncRunButtonPresentation();
      this.waitForMcpServer(turnId, calls, 'MCP server could not be reached');
      return;
    }
    this.serverWaitSince.delete(turnId);
    health.report('mcp-connection', 'ok', 'Last tool batch reached the MCP server');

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

    await this.deliverResults(turnId, batch, orderedResults);
  }

  /** Send a turn's results to Gemini as ONE message (retrying, and surfacing a failure to deliver). */
  private async deliverResults(
    turnId: string,
    batch: { cancelled: boolean },
    orderedResults: SettledToolCall[],
  ): Promise<void> {
    const combinedMessage = orderedResults
      .map(r => `<function_result call_id="${r.callId}">\n${r.output}\n</function_result>`)
      .join('\n\n');

    this.deliveringBatch = batch;
    // Sets isDeliveringResults, which keeps the busy state until the send is over; from then on
    // `mcp:prompt-submitted` and the request itself do.
    const sending = this.sendToolResults(combinedMessage, () => batch.cancelled);
    this.activeBatch = null;
    composerBridge.syncRunButtonPresentation();
    const sent = await sending;
    if (this.deliveringBatch === batch) this.deliveringBatch = null;
    if (batch.cancelled) {
      composerBridge.syncRunButtonPresentation();
      return;
    }

    if (!sent) {
      composerBridge.syncRunButtonPresentation();
      logger.error(`Failed to auto-send combined tool results for turn ${turnId}`);
      this.reportUndeliveredResults(combinedMessage, orderedResults.length);
    } else {
      composerBridge.syncRunButtonPresentation();
      logger.debug(`Auto-sent combined tool results (${orderedResults.length} call(s)) for turn ${turnId}`);
    }
  }

  /**
   * Cross-check the network capture against a reply that is visible in the DOM. The capture is what
   * runs tool calls for off-screen replies, so a mismatch here predicts failures there.
   */
  private checkResponseTap(turn: HTMLElement, domCallCount: number, captured: CapturedGenerateResponse | null): void {
    if (this.lastPromptSubmittedAt === 0) return; // reply not produced by a send we observed
    if (!captured) {
      health.report(
        'response-tap',
        'warn',
        'No GenerateContent response was captured for the last reply (request URL or transport may have changed)',
      );
      return;
    }
    const domText = (turn.textContent || '').trim();
    if (captured.extractedText.length === 0 && domText.length > 0) {
      health.report(
        'response-tap',
        'fail',
        'A GenerateContent response was captured but no reply text could be extracted from it (response format changed)',
        captured.rawPreview,
      );
      return;
    }
    // Fewer cards than captured calls is normal: the reply may still be typed out on the page.
    if (captured.toolCalls.length < domCallCount) {
      health.report(
        'response-tap',
        'warn',
        `Reply shows ${domCallCount} tool call(s) but only ${captured.toolCalls.length} were parsed from the network response`,
        captured.rawPreview,
      );
      return;
    }
    health.report(
      'response-tap',
      'ok',
      `Last reply: ${captured.toolCalls.length} tool call(s) captured, ${domCallCount} already rendered`,
    );
  }

  /**
   * Send combined tool results, retrying a few times: the usual causes of failure (Run button still
   * disabled, AI Studio still finishing the previous generation) are transient.
   */
  private async sendToolResults(
    message: string,
    isCancelled: () => boolean,
    attempts = SEND_ATTEMPTS,
  ): Promise<boolean> {
    this.isDeliveringResults = true;
    try {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        if (isCancelled()) return false;
        if (await composerBridge.sendSystemMessage(message)) return true;
        if (attempt < attempts) {
          logger.warn(`Sending tool results failed (attempt ${attempt}/${attempts}); retrying`);
          await sleep(SEND_RETRY_DELAY_MS);
        }
      }
      return false;
    } finally {
      this.isDeliveringResults = false;
    }
  }

  /** Tool results that could not be delivered stay visible with a Retry instead of being lost. */
  private reportUndeliveredResults(message: string, count: number): void {
    this.showIssueWithAutoRetry(
      {
        label: 'Not sent',
        message: `Results of ${count} tool call(s) could not be sent to Gemini; retrying automatically.`,
        retryLabel: 'Send now',
        onRetry: async () => {
          const isSameChat = chatNavigation.trackCurrentChat();
          const sending = this.sendToolResults(message, () => !isSameChat(), 1);
          composerBridge.syncRunButtonPresentation();
          const sent = await sending;
          composerBridge.syncRunButtonPresentation();
          if (!sent && isSameChat()) this.reportUndeliveredResults(message, count);
        },
      },
      () => !composerBridge.isModelGenerating(),
      AUTO_RESEND_MS,
    );
  }

  /**
   * Tool calls that could not reach the MCP server wait for it (it reconnects on its own within ~15s)
   * and re-run automatically, but only up to the user's `mcpUnreachableTimeoutSec`: after that Gemini is
   * told the calls failed, so an unattended session never hangs on a server that is not coming back.
   */
  private waitForMcpServer(turnId: string, calls: CollectedToolCall[], reason: string): void {
    const timeoutMs = useUIStore.getState().mcpUnreachableTimeoutSec * 1000;
    const since = this.serverWaitSince.get(turnId) ?? Date.now();
    this.serverWaitSince.set(turnId, since);
    const deadline = since + timeoutMs;
    health.report('mcp-connection', 'warn', `${reason}; tool calls waited (turn ${turnId})`);
    calls.forEach(c => {
      if (c.blockEl && document.contains(c.blockEl)) setCardExecutionState(c.blockEl, 'waiting');
    });

    if (Date.now() >= deadline) {
      void this.failCallsAsUnreachable(turnId, calls, reason, Math.round((Date.now() - since) / 1000));
      return;
    }

    const waitSec = Math.round(timeoutMs / 1000);
    this.showIssueWithAutoRetry(
      {
        label: 'Waiting for MCP',
        message: `${reason}. ${calls.length} tool call(s) will run when it is back, or report an error to Gemini after ${waitSec}s.`,
        retryLabel: 'Run now',
        onRetry: () => this.executeTurnBatch(turnId, calls),
      },
      () => this.isMcpConnected() && !composerBridge.isModelGenerating(),
      this.isMcpConnected() ? RETRY_WHILE_CONNECTED_MS : AUTO_RETRY_CHECK_MS,
      { at: deadline, run: () => void this.executeTurnBatch(turnId, calls) },
    );
  }

  /** The wait deadline passed: report every call as failed so Gemini can decide how to continue. */
  private async failCallsAsUnreachable(
    turnId: string,
    calls: CollectedToolCall[],
    reason: string,
    waitedSec: number,
  ): Promise<void> {
    this.serverWaitSince.delete(turnId);
    const error = `${reason} (waited ${waitedSec}s). The tool did not run.`;
    logger.warn(`Giving up waiting for MCP for turn ${turnId}: ${error}`);
    calls.forEach(c => {
      if (c.blockEl && document.contains(c.blockEl)) setCardExecutionResult(c.blockEl, false, error);
    });
    const batch = { turnId, cancelled: false, calls };
    this.activeBatch = null;
    await this.deliverResults(
      turnId,
      batch,
      calls.map(c => ({
        callId: c.meta.callId,
        functionName: c.meta.functionName,
        ok: false,
        output: `ERROR: ${error}`,
      })),
    );
  }

  private isMcpConnected(): boolean {
    return Boolean(mcpClient?.isReady()) && useConnectionStore.getState().status === 'connected';
  }

  /**
   * Show a stalled-turn issue and retry it on its own once `canRetry()` holds. Stops as soon as the
   * issue is no longer the one shown (retried, dismissed, superseded by a new message, chat switched).
   */
  private showIssueWithAutoRetry(
    issue: TurnIssue,
    canRetry: () => boolean,
    checkEveryMs: number,
    deadline?: { at: number; run: () => void },
  ): void {
    this.stopAutoRetry();
    composerBridge.showTurnIssue(issue);
    // Poll often enough to honour the deadline even when retries are spaced out.
    const tickMs = deadline ? Math.min(checkEveryMs, AUTO_RETRY_CHECK_MS) : checkEveryMs;
    let lastAttemptAt = Date.now();
    this.autoRetryTimer = setInterval(() => {
      if (composerBridge.getTurnIssue() !== issue) {
        this.stopAutoRetry();
        return;
      }
      if (deadline && Date.now() >= deadline.at && !composerBridge.isModelGenerating()) {
        this.stopAutoRetry();
        composerBridge.clearTurnIssue();
        deadline.run();
        return;
      }
      if (Date.now() - lastAttemptAt < checkEveryMs || !canRetry()) return;
      lastAttemptAt = Date.now();
      this.stopAutoRetry();
      logger.debug(`Auto-retrying stalled turn: ${issue.label}`);
      composerBridge.clearTurnIssue();
      void Promise.resolve(issue.onRetry?.()).catch(err => logger.error('Auto-retry failed:', err));
    }, tickMs);
  }

  private stopAutoRetry(): void {
    if (this.autoRetryTimer) clearInterval(this.autoRetryTimer);
    this.autoRetryTimer = null;
  }
}

export const toolTurnOrchestrator = ToolTurnOrchestrator.getInstance();
