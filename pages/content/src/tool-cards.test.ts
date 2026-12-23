// Run: pnpm -F @extension/content-script test
//
// Tool-call cards: they follow their source block while a reply is typed out, and follow AI Studio's theme.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';

const happy = new Window({ url: 'https://aistudio.google.com/prompts/test-chat' });
Object.assign(globalThis, {
  window: happy,
  document: happy.document,
  location: happy.location,
  localStorage: happy.localStorage,
  HTMLElement: happy.HTMLElement,
  HTMLPreElement: happy.HTMLPreElement,
  HTMLButtonElement: happy.HTMLButtonElement,
  Element: happy.Element,
  Node: happy.Node,
  MutationObserver: happy.MutationObserver,
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
});

const { processFunctionCalls } = await import('./render_prescript/src/observer/mutationObserver');
const { renderedFunctionBlocks, setCardInterrupted } = await import('./render_prescript/src/renderer/index');
const { extractJSONParameters, findUnreadableParameter } =
  await import('./render_prescript/src/parser/jsonFunctionParser');
const { startThemeMonitoring } = await import('./render_prescript/src/utils/themeDetector');
const { processFunctionResults } = await import('./render_prescript/src/observer/functionResultObserver');
const { health } = await import('./aistudio/health');
const { registerProbes } = await import('./aistudio/probes');

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const start = (id: number) => `{"type": "function_call_start", "name": "read_file", "call_id": ${id}}\n`;
const rest = (id: number) =>
  `{"type": "parameter", "key": "path", "value": "/a"}\n{"type": "function_call_end", "call_id": ${id}}\n`;
const body = happy.document.body as unknown as HTMLElement;
const cards = () => Array.from(body.querySelectorAll<HTMLElement>('.function-block'));

function addBlock(text: string): HTMLPreElement {
  const pre = document.createElement('pre');
  pre.textContent = text;
  body.replaceChildren(pre);
  processFunctionCalls();
  return pre;
}

test('a card completes while its call is typed out, and later calls get their own cards', async () => {
  const pre = addBlock(start(1));
  assert.equal(cards().length, 1);
  assert.ok(cards()[0].classList.contains('function-loading'));
  assert.equal(pre.dataset.monitoredNode, cards()[0].dataset.blockId, 'monitored under the id of its card');

  pre.textContent = start(1) + rest(1);
  await wait(150);
  assert.ok(cards()[0].classList.contains('function-complete'));
  assert.equal(cards()[0]._mcpCallMeta?.callId, '1');

  pre.textContent = start(1) + rest(1) + start(2) + rest(2);
  await wait(150);
  assert.deepEqual(
    cards().map(c => c._mcpCallMeta?.callId),
    ['1', '2'],
  );
});

test('an interrupted card says so, and recovers if its call completes after all', async () => {
  const pre = addBlock(start(1));
  const card = cards()[0];
  setCardInterrupted(card);
  setCardInterrupted(card);
  assert.equal(card.classList.contains('function-loading'), false);
  assert.equal(card.querySelectorAll('.stalled-indicator').length, 1);

  pre.textContent = start(1) + rest(1);
  await wait(150);
  assert.ok(card.classList.contains('function-complete'));
  assert.equal(card.classList.contains('function-stalled'), false);
  assert.equal(card.querySelector('.stalled-indicator'), null);
});

test('ordinary code gets no card', () => {
  for (const code of [
    'messages = [\n  {"type": "text", "text": "hi"},\n]',
    '{"type": "function", "name": "x"}',
    '<function_calls>\n<invoke name="x"></invoke>\n</function_calls>',
  ]) {
    addBlock(code);
    assert.equal(cards().length, 0, code);
  }
});

test('a value broken by an unescaped quote is reported instead of being cut short', () => {
  const callWith = (value: string) =>
    `${start(1)}{"type": "parameter", "key": "command", "value": "${value}"}\n{"type": "function_call_end", "call_id": 1}`;
  assert.equal(findUnreadableParameter(callWith('echo "hi" && make')), 'command');
  assert.equal(findUnreadableParameter(callWith('echo \\"hi\\" && make')), null);
  // JSON.parse rejects \\d, but the value is whole.
  assert.equal(findUnreadableParameter(callWith('grep \\d+')), null);
  assert.ok('command' in extractJSONParameters(callWith('grep \\d+')));
});

test('blocks removed from the page are forgotten', () => {
  addBlock(start(1) + rest(1));
  const id = cards()[0].dataset.blockId!;
  assert.ok(renderedFunctionBlocks.has(id));
  body.replaceChildren();
  processFunctionCalls();
  assert.equal(renderedFunctionBlocks.has(id), false);
});

test('cards follow the theme class AI Studio puts on <body>', async () => {
  body.className = 'light-theme';
  startThemeMonitoring();
  addBlock(start(1) + rest(1));
  assert.ok(cards()[0].classList.contains('theme-light'));
  body.className = 'dark-theme';
  await wait(20);
  assert.ok(cards()[0].classList.contains('theme-dark'));
  assert.equal(cards()[0].classList.contains('theme-light'), false);
});

test('Diagnostics notices a tool call or result that is shown as text', () => {
  registerProbes();
  const status = () => health.run('tool-cards')?.status;
  const turn = (role: string, html: string) =>
    `<ms-chat-turn><div data-turn-role="${role}"><div class="turn-content">${html}</div></div></ms-chat-turn>`;
  const result = '&lt;function_result call_id="1"&gt;ok&lt;/function_result&gt;';

  body.innerHTML = turn('User', '<ms-text-chunk>Hi</ms-text-chunk>');
  assert.equal(status(), 'n/a');
  body.innerHTML = turn('Model', `<pre>${start(1)}${rest(1)}</pre>`);
  assert.equal(status(), 'warn');
  processFunctionCalls();
  assert.equal(status(), 'ok');
  body.innerHTML += turn('User', `<ms-text-chunk>${result}</ms-text-chunk>`);
  assert.equal(status(), 'warn');
  processFunctionResults();
  assert.equal(status(), 'ok');
});
