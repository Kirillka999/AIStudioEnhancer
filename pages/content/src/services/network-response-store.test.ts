// Run: pnpm -F @extension/content-script test
//
// Parses the GenerateContent payload format AI Studio streams back. When AI Studio changes that format,
// capture a fresh response (`node scripts/ff-debug.mjs raw '{"action":"last-net-response"}'`), save it
// under `src/services/__fixtures__/`, and add a case here.
import assert from 'node:assert/strict';
import { test } from 'node:test';

// Minimal window for NetworkResponseStore.initialize(): it listens for postMessage from response-tap.js.
let messageHandler: ((ev: unknown) => void) | null = null;
const fakeWindow = {
  location: { origin: 'https://aistudio.google.com' },
  addEventListener: (_type: string, fn: (ev: unknown) => void) => {
    messageHandler = fn;
  },
  removeEventListener: () => {
    messageHandler = null;
  },
};
(globalThis as unknown as { window: unknown }).window = fakeWindow;

const { extractVisibleModelText, extractToolCallsFromModelText, networkResponseStore } = await import(
  './network-response-store'
);

const fence = '```';
const call = (name: string, id: number, key: string, value: string) =>
  [
    `{"type": "function_call_start", "name": "${name}", "call_id": ${id}}`,
    `{"type": "parameter", "key": "${key}", "value": "${value}"}`,
    `{"type": "function_call_end", "call_id": ${id}}`,
  ].join('\n');

const visibleText = `Let me check.\n${fence}jsonl\n${call('read_file', 1, 'path', '/a.txt')}\n${call('list_dir', 2, 'path', '/')}\n${fence}\n`;

/** MakerSuite-shaped batch: parts are `[null, text, ...]`; thought parts carry a truthy flag at index >= 2. */
const makerSuiteBody = (parts: unknown[][]) => `)]}'\n${JSON.stringify([[[[[[parts]]]]]])}`;

test('visible text is extracted and thought parts are skipped', () => {
  const body = makerSuiteBody([
    [null, 'I should read the file first', null, null, null, null, null, null, null, null, null, null, 1],
    [null, visibleText],
  ]);
  const text = extractVisibleModelText(body);
  assert.equal(text, visibleText);
  assert.ok(!text.includes('I should read the file first'));
});

test('streamed SSE-style frames are concatenated', () => {
  const body = [`data: ${JSON.stringify([[null, 'Hello ']])}`, `data: ${JSON.stringify([[null, 'world']])}`, 'data: [DONE]'].join(
    '\n',
  );
  assert.equal(extractVisibleModelText(body), 'Hello world');
});

test('tool calls are parsed from fenced JSONL with their call ids and params', () => {
  const calls = extractToolCallsFromModelText(visibleText);
  assert.deepEqual(
    calls.map(c => [c.functionName, c.callId, c.params]),
    [
      ['read_file', '1', { path: '/a.txt' }],
      ['list_dir', '2', { path: '/' }],
    ],
  );
});

test('incomplete calls (no function_call_end) are not returned', () => {
  const partial = `${fence}jsonl\n{"type": "function_call_start", "name": "read_file", "call_id": 1}\n${fence}`;
  assert.deepEqual(extractToolCallsFromModelText(partial), []);
});

test('takeCapturedSince only returns a response newer than the submit, and only once', () => {
  networkResponseStore.initialize();
  assert.ok(messageHandler, 'store listens for response-tap messages');

  const post = (ts: number) =>
    messageHandler!({
      source: fakeWindow,
      origin: fakeWindow.location.origin,
      data: {
        source: 'aistudio-enhancer-response-tap',
        type: 'generate-content-complete',
        url: 'https://aistudio.google.com/$rpc/MakerSuiteService/GenerateContent',
        body: makerSuiteBody([[null, visibleText]]),
        ts,
      },
    });

  post(1000);
  // Previous turn's response (completed before the latest submit at t=2000) must never be reused.
  assert.equal(networkResponseStore.takeCapturedSince(2000), null);

  post(3000);
  const captured = networkResponseStore.takeCapturedSince(2000);
  assert.equal(captured?.toolCalls.length, 2);
  // Consumed: a second virtualized turn cannot pick up the same response again.
  assert.equal(networkResponseStore.takeCapturedSince(2000), null);

  networkResponseStore.cleanup();
});
