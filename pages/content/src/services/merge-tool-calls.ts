/**
 * AI Studio "types out" a reply after its response has already completed, so when generation ends the DOM
 * can still be missing some (or all) tool-call cards. The captured network response is complete: keep the
 * cards that are already rendered and take the calls that are not from the capture.
 */
export interface MergeableToolCall {
  blockEl: unknown;
  meta: { functionName: string; callId: string };
}

export function mergeToolCalls<T extends MergeableToolCall>(domCalls: T[], capturedCalls: T[]): T[] {
  if (domCalls.length >= capturedCalls.length) return domCalls;
  const unmatched = [...domCalls];
  return capturedCalls.map(captured => {
    const idx = unmatched.findIndex(
      dom => dom.meta.functionName === captured.meta.functionName && dom.meta.callId === captured.meta.callId,
    );
    return idx === -1 ? captured : unmatched.splice(idx, 1)[0];
  });
}
