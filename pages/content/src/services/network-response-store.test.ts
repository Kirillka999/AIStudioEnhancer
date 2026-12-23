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

const {
  extractVisibleModelText,
  extractToolCallsFromModelText,
  isErrorResponse,
  isInternalError,
  networkResponseStore,
} = await import('./network-response-store');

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
  const body = [
    `data: ${JSON.stringify([[null, 'Hello ']])}`,
    `data: ${JSON.stringify([[null, 'world']])}`,
    'data: [DONE]',
  ].join('\n');
  assert.equal(extractVisibleModelText(body), 'Hello world');
});

test('a call is found after an ordinary code block, and when its own block is not closed', () => {
  const python = `${fence}python\nprint("hi")\n${fence}\n`;
  const block = `${fence}jsonl\n${call('read_file', 1, 'path', '/a.txt')}\n`;
  for (const text of [`${python}Now the call:\n${block}${fence}\n`, python + block]) {
    assert.deepEqual(
      extractToolCallsFromModelText(text).map(c => c.params),
      [{ path: '/a.txt' }],
    );
  }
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

const post = (data: Record<string, unknown>) =>
  messageHandler!({
    source: fakeWindow,
    origin: fakeWindow.location.origin,
    data: { source: 'aistudio-enhancer-response-tap', ...data },
  });
const postBody = (startedAt: number, text = visibleText) =>
  post({
    type: 'generate-content-complete',
    url: 'https://aistudio.google.com/$rpc/MakerSuiteService/GenerateContent',
    body: makerSuiteBody([[null, text]]),
    startedAt,
    ts: startedAt + 500,
  });

test('requests are tracked from start to end, ignoring ones sent before the current prompt', () => {
  networkResponseStore.initialize();
  let changes = 0;
  networkResponseStore.onRequestChange(() => changes++);

  post({ type: 'generate-content-start', id: 1, startedAt: 1000 });
  assert.equal(networkResponseStore.isRequestInFlightSince(1000), true);
  assert.equal(networkResponseStore.isRequestInFlightSince(2000), false, 'answers an earlier prompt');
  assert.equal(networkResponseStore.hasRequestStartedSince(2000), false);

  post({ type: 'generate-content-start', id: 2, startedAt: 2500 });
  post({ type: 'generate-content-end', id: 1, startedAt: 1000 });
  assert.equal(networkResponseStore.isRequestInFlightSince(2000), true, 'the other request is still running');

  post({ type: 'generate-content-end', id: 2, startedAt: 2500 }); // e.g. aborted or rate-limited: no body
  assert.equal(networkResponseStore.isRequestInFlightSince(0), false);
  assert.equal(networkResponseStore.hasRequestStartedSince(2000), true);
  assert.equal(changes, 4);
  networkResponseStore.cleanup();
});

test('takeCapturedSince only returns the reply to a request sent after the submit, and only once', () => {
  networkResponseStore.initialize();

  // An earlier prompt's response, even though it completes (1900 + 500) after the submit at 2000.
  postBody(1900);
  assert.equal(networkResponseStore.takeCapturedSince(2000), null);

  postBody(2010);
  assert.equal(networkResponseStore.peekCapturedSince(2000)?.toolCalls.length, 2);
  assert.equal(networkResponseStore.takeCapturedSince(2000)?.toolCalls.length, 2);
  // Consumed: a second turn cannot pick up the same response again.
  assert.equal(networkResponseStore.takeCapturedSince(2000), null);
  networkResponseStore.cleanup();
});

test('a call whose arguments contain a code fence is parsed, and so are the calls after it', () => {
  const text = `Saving.\n${fence}jsonl\n${call('write_file', 1, 'content', `# Doc\\n${fence}js\\nx()\\n${fence}\\n`)}\n${call('read_file', 2, 'path', '/a')}\n${fence}\n`;
  const calls = extractToolCallsFromModelText(text);
  assert.deepEqual(
    calls.map(c => c.callId),
    ['1', '2'],
  );
  assert.ok(String(calls[0].params.content).includes(`${fence}js`));
});

test('a reply cut off inside a call reports more started than complete calls', () => {
  networkResponseStore.initialize();
  postBody(5000, `${visibleText}\n${fence}jsonl\n{"type": "function_call_start", "name": "x", "call_id": 3}\n`);
  const captured = networkResponseStore.takeCapturedSince(5000);
  assert.equal(captured?.startedCallCount, 3);
  assert.equal(captured?.toolCalls.length, 2);
  networkResponseStore.cleanup();
});

test('an internal error is told from other errors by its code', () => {
  const withStatus = (code: number) => `[[[[[[[[null,"Half a reply"]],"model"]]]]],[${code},"message"]]`;
  for (const code of [2, 4, 13]) assert.equal(isInternalError(withStatus(code), 200), true, `code ${code}`);
  // OK, cancelled, bad request, permission, rate limit, model overloaded, signed out
  for (const code of [0, 1, 3, 7, 8, 14, 16])
    assert.equal(isInternalError(withStatus(code), 200), false, `code ${code}`);
  assert.equal(isInternalError('[,[13,"Internal error encountered."]]', 500), true);
  assert.equal(isInternalError('[,[8,"Quota exceeded"]]', 500), false, 'the code in the body goes first');
});

test('without a code in the body the HTTP status decides', () => {
  for (const status of [500, 502, 504]) assert.equal(isInternalError('', status), true, `HTTP ${status}`);
  for (const status of [0, 200, 400, 401, 403, 429, 503])
    assert.equal(isInternalError('', status), false, `HTTP ${status}`);
  assert.equal(isInternalError('<html>Bad gateway</html>', 502), true);
});

test('a rate limit is an error too, a reply is not', () => {
  assert.equal(isErrorResponse('[,[8,"You exceeded your current quota"]]', 429), true);
  assert.equal(isErrorResponse('', 403), true);
  assert.equal(isErrorResponse(makerSuiteBody([[null, visibleText]]), 200), false);
});

test('a reply that quotes the error is not an error', () => {
  const body = makerSuiteBody([[null, 'It says [13,"An internal error has occurred."]']]);
  assert.equal(isInternalError(body, 200), false);
});
