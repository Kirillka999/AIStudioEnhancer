/**
 * NetworkResponseStore
 *
 * Receives passive read-only `GenerateContent` response payloads posted by
 * `chrome-extension/public/response-tap.js` (MAIN world, document_start).
 *
 * Parses out the model's visible response text (excluding thinking/thought parts)
 * and extracts complete JSONL tool calls so `ToolTurnOrchestrator` can execute
 * tool calls immediately in the background even when AI Studio's virtual scroll
 * leaves the new `<ms-chat-turn>` unmounted off-screen.
 */

import { createLogger } from '@extension/shared/lib/logger';
import {
  splitJSONFunctionSegments,
  extractJSONFunctionInfo,
  extractJSONParameters,
  analyzeJSONSegment,
} from '../render_prescript/src/parser/jsonFunctionParser';

const logger = createLogger('NetworkResponseStore');

const SOURCE = 'aistudio-enhancer-response-tap';

export interface NetworkExtractedToolCall {
  functionName: string;
  callId: string;
  params: Record<string, any>;
  rawSegment: string;
}

export interface CapturedGenerateResponse {
  url: string;
  ts: number;
  /** When its request was sent: tells which prompt it answers. */
  startedAt: number;
  rawPreview: string;
  extractedText: string;
  toolCalls: NetworkExtractedToolCall[];
  /** The request failed with what AI Studio shows as "An internal error has occurred." */
  isInternalError: boolean;
  /** The request failed, with this or any other error. */
  isError: boolean;
  /** Calls the reply started, including one cut off before its function_call_end. */
  startedCallCount: number;
}

/** gRPC codes of failures on Google's side: UNKNOWN, DEADLINE_EXCEEDED, INTERNAL. */
const INTERNAL_ERROR_CODES = [2, 4, 13];

/** The code of a failed request; it is in the body: `[[...chunks], [code, "message"]]`. */
function readErrorCode(rawBody: string): number | null {
  try {
    const code = JSON.parse(rawBody.trim().replace(/^\[,/, '[null,'))[1]?.[0];
    return typeof code === 'number' ? code : null;
  } catch {
    return null;
  }
}

export const isErrorResponse = (rawBody: string, httpStatus: number): boolean =>
  Boolean(readErrorCode(rawBody)) || httpStatus >= 400;

/**
 * Tells an internal error from every other one (rate limit, overloaded model, rejected prompt, ...) by its code,
 * like AI Studio does: the text in the chat may be translated or not be on the page at all.
 *
 * The body has a code also when the reply broke off half-way with HTTP 200. Without one AI Studio goes by the HTTP
 * status: 429 is the rate limit, 501 and 503 have codes of their own.
 */
export function isInternalError(rawBody: string, httpStatus: number): boolean {
  const code = readErrorCode(rawBody);
  if (code !== null) return INTERNAL_ERROR_CODES.includes(code);
  return httpStatus >= 500 && httpStatus !== 501 && httpStatus !== 503;
}

/**
 * Recursively walk MakerSuite's nested array JSON chunks and collect non-thought
 * text parts.
 *
 * In Google AI Studio's MakerSuite `GenerateContent` streaming response, each
 * candidate chunk contains a parts array where each part is an array such as:
 *   [null, "visible text"]
 * whereas thinking/thought parts carry a boolean/integer thought flag (e.g.
 * trailing `1` / `true` in a longer part tuple).
 *
 * We defensively walk candidate chunks and skip any part array that carries a
 * truthy thought marker at index >= 2 (or object `{ thought: true }`).
 */
function collectVisibleTextFromParsedJson(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return;

  if (Array.isArray(node)) {
    // Check if this array looks like a MakerSuite `Part` tuple: [null, "text", ...]
    // Typical visible text part: [null, "..."] (length 2)
    // Typical thought part: [null, "...", ..., 1] or [null, "...", ..., true]
    if (node.length >= 2 && node[0] === null && typeof node[1] === 'string') {
      const hasThoughtFlag = node.slice(2).some(v => v === true || v === 1);
      if (!hasThoughtFlag) {
        out.push(node[1]);
      }
      return;
    }

    for (let i = 0; i < node.length; i++) {
      collectVisibleTextFromParsedJson(node[i], out);
    }
    return;
  }

  // Standard Gemini REST JSON object shape fallback ({ candidates: [{ content: { parts: [...] } }] })
  const obj = node as Record<string, unknown>;
  if (typeof obj.text === 'string' && !obj.thought) {
    out.push(obj.text);
    return;
  }
  for (const val of Object.values(obj)) {
    collectVisibleTextFromParsedJson(val, out);
  }
}

export function extractVisibleModelText(rawBody: string): string {
  const trimmed = rawBody.trim().replace(/^\)\]\}'\s*/, '');
  if (!trimmed) return '';

  const textParts: string[] = [];

  // Try parsing the entire payload as a single JSON value first (standard batched array)
  try {
    const parsed = JSON.parse(trimmed);
    collectVisibleTextFromParsedJson(parsed, textParts);
    if (textParts.length > 0) {
      return textParts.join('');
    }
  } catch {
    // Streaming chunked responses may contain multiple JSON frames or SSE `data:` lines
    const lines = trimmed.split('\n');
    for (const line of lines) {
      const clean = line.replace(/^data:\s*/, '').trim();
      if (!clean || clean === '[DONE]') continue;
      if (!clean.startsWith('[') && !clean.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(clean);
        collectVisibleTextFromParsedJson(parsed, textParts);
      } catch {
        /* skip non-JSON framing line */
      }
    }
  }

  return textParts.join('');
}

export function extractToolCallsFromModelText(text: string): NetworkExtractedToolCall[] {
  if (!text || !text.includes('function_call_start')) return [];

  const results: NetworkExtractedToolCall[] = [];
  // Every code block has to match, whatever its language, or its closing fence is taken for an opening one.
  // Fences count only at the start of a line: call arguments may contain ``` themselves. The last block may
  // have no closing fence.
  const fenceRegex = /^[ \t]*```[^\n`]*\n([\s\S]*?)(?:^[ \t]*```[ \t]*\r?$|$(?![\s\S]))/gm;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(text)) !== null) {
    const blockBody = (match[1] || '').trim();
    if (!blockBody.includes('function_call_start')) continue;

    const segments = splitJSONFunctionSegments(blockBody);
    const candidateSegments = segments.length > 0 ? segments : [blockBody];

    for (const seg of candidateSegments) {
      const analysis = analyzeJSONSegment(seg);
      if (!analysis.isComplete) continue;
      const info = extractJSONFunctionInfo(seg);
      if (!info.functionName) continue;
      const params = extractJSONParameters(seg);
      results.push({
        functionName: info.functionName,
        callId: info.callId || String(results.length + 1),
        params,
        rawSegment: seg,
      });
    }
  }

  return results;
}

class NetworkResponseStore {
  private static instance: NetworkResponseStore | null = null;
  private isInitialized = false;
  private lastCaptured: CapturedGenerateResponse | null = null;
  private consumedCapture: CapturedGenerateResponse | null = null;
  /** Request id -> when it was sent. */
  private requestsInFlight = new Map<number, number>();
  private lastRequestStartedAt = 0;
  private requestListeners = new Set<() => void>();
  private messageHandler: ((ev: MessageEvent) => void) | null = null;

  static getInstance(): NetworkResponseStore {
    if (!NetworkResponseStore.instance) {
      NetworkResponseStore.instance = new NetworkResponseStore();
    }
    return NetworkResponseStore.instance;
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    this.messageHandler = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== window.location.origin) return;
      const data = ev.data;
      if (!data || data.source !== SOURCE) return;
      if (data.type === 'generate-content-start') {
        const startedAt = typeof data.startedAt === 'number' ? data.startedAt : Date.now();
        this.requestsInFlight.set(data.id, startedAt);
        this.lastRequestStartedAt = Math.max(this.lastRequestStartedAt, startedAt);
        this.notifyRequestListeners();
        return;
      }
      if (data.type === 'generate-content-end') {
        this.requestsInFlight.delete(data.id);
        this.notifyRequestListeners();
        return;
      }
      if (data.type !== 'generate-content-complete') return;

      const body = typeof data.body === 'string' ? data.body : '';
      const url = typeof data.url === 'string' ? data.url : '';
      const ts = typeof data.ts === 'number' ? data.ts : Date.now();

      const extractedText = extractVisibleModelText(body);
      const toolCalls = extractToolCallsFromModelText(extractedText);

      this.lastCaptured = {
        url,
        ts,
        startedAt: typeof data.startedAt === 'number' ? data.startedAt : ts,
        rawPreview: body.slice(0, 1500),
        extractedText,
        toolCalls,
        isInternalError: isInternalError(body, Number(data.httpStatus)),
        isError: isErrorResponse(body, Number(data.httpStatus)),
        startedCallCount: (extractedText.match(/"type"\s*:\s*"function_call_start"/g) ?? []).length,
      };

      logger.debug(
        `Captured GenerateContent response (${body.length} bytes, ${extractedText.length} text chars, ${toolCalls.length} tool call(s))`,
      );
    };

    window.addEventListener('message', this.messageHandler);
    logger.debug('NetworkResponseStore initialized');
  }

  public cleanup(): void {
    if (this.messageHandler) {
      window.removeEventListener('message', this.messageHandler);
      this.messageHandler = null;
    }
    this.requestsInFlight.clear();
    this.notifyRequestListeners();
    this.requestListeners.clear();
    this.isInitialized = false;
  }

  private notifyRequestListeners(): void {
    Array.from(this.requestListeners).forEach(fn => fn());
  }

  /**
   * Called whenever a GenerateContent request starts or ends. Failed and aborted requests end too, and a
   * completed body is stored before its request ends.
   */
  public onRequestChange(fn: () => void): () => void {
    this.requestListeners.add(fn);
    return () => this.requestListeners.delete(fn);
  }

  public hasRequestStartedSince(ts: number): boolean {
    return this.lastRequestStartedAt > 0 && this.lastRequestStartedAt >= ts;
  }

  /** Requests sent before `ts` belong to an earlier prompt or another chat and are ignored. */
  public isRequestInFlightSince(ts: number): boolean {
    return Array.from(this.requestsInFlight.values()).some(startedAt => startedAt >= ts);
  }

  public getLastCaptured(): CapturedGenerateResponse | null {
    return this.lastCaptured;
  }

  /** The latest response to a request sent at or after `sinceTs`, unless it has been consumed. */
  public peekCapturedSince(sinceTs: number): CapturedGenerateResponse | null {
    const captured = this.lastCaptured;
    if (!captured || this.consumedCapture === captured || captured.startedAt < sinceTs) return null;
    return captured;
  }

  /**
   * Consume that response. `sinceTs` is when the prompt of the current turn was submitted: without it, a
   * missed capture would hand back the *previous* turn's response and re-run its tool calls.
   */
  public takeCapturedSince(sinceTs: number): CapturedGenerateResponse | null {
    const captured = this.peekCapturedSince(sinceTs);
    if (!captured) return null;
    this.consumedCapture = captured;
    return captured;
  }
}

export const networkResponseStore = NetworkResponseStore.getInstance();
