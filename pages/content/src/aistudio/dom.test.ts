// Run: pnpm -F @extension/content-script test
//
// Checks every accessor in `dom.ts` against real AI Studio markup saved in `__fixtures__/`.
// When AI Studio changes its frontend: re-capture with `node scripts/capture-aistudio-fixtures.mjs idle`
// (and `generating` while a reply streams), run these tests, and fix `dom.ts` until they pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Window } from 'happy-dom';

const happy = new Window({ url: 'https://aistudio.google.com/prompts/test-chat' });
Object.assign(globalThis, {
  window: happy,
  document: happy.document,
  HTMLElement: happy.HTMLElement,
  HTMLButtonElement: happy.HTMLButtonElement,
  Node: happy.Node,
});

const dom = await import('./dom');

const fixture = (name: string): string => fs.readFileSync(path.join(import.meta.dirname, '__fixtures__', name), 'utf8');

/** Replace the page body with the given fixtures (in order). */
const mount = (...names: string[]): void => {
  happy.document.body.innerHTML = names.map(fixture).join('\n');
};

test('Run button: idle fixture reads as idle', () => {
  mount('run-button-idle.html');
  assert.ok(dom.getRunButtonHost());
  assert.ok(dom.getRunButton());
  assert.equal(dom.getRunButtonState(), 'idle');
  assert.equal(dom.isGenerating(), false);
});

test('Run button: generating fixture reads as generating', () => {
  mount('run-button-generating.html');
  assert.equal(dom.getRunButtonState(), 'generating');
  assert.equal(dom.isGenerating(), true);
});

test('Run button: neither marker → unknown (treated as busy); no button → missing', () => {
  mount('run-button-idle.html');
  dom.getRunButton()!.querySelector(dom.AISTUDIO.runButtonIdleLabel.sel)!.remove();
  assert.equal(dom.getRunButtonState(), 'unknown');
  assert.equal(dom.isGenerating(), true);

  happy.document.body.innerHTML = '';
  assert.equal(dom.getRunButtonState(), 'missing');
  assert.equal(dom.isGenerating(), false);
});

test('Chat turns: roles, thought turns and the latest non-thought turn', () => {
  mount('turn-user.html', 'turn-thought.html', 'turn-model.html');
  const [user, thought, model] = dom.getChatTurns();
  assert.equal(dom.getChatTurns().length, 3);
  assert.equal(dom.getTurnRole(user), 'User');
  assert.equal(dom.getTurnRole(model), 'Model');
  assert.equal(dom.isThoughtTurn(thought), true);
  assert.equal(dom.isThoughtTurn(model), false);
  assert.equal(dom.getLatestNonThoughtTurn(), model);
  assert.ok(user.id && model.id, 'turns carry ids (used to avoid running a turn twice)');
});

test('Chat turns: content inside a turn is attributed to it', () => {
  mount('turn-user.html', 'turn-model.html');
  const [user, model] = dom.getChatTurns();
  const userText = user.querySelector('ms-text-chunk')!;
  const modelChild = model.querySelector(dom.AISTUDIO.turnContent.sel)!.firstElementChild!;
  assert.equal(dom.isInUserTurn(userText), true);
  assert.equal(dom.isInUserTurn(modelChild), false);
  assert.equal(dom.getEnclosingTurn(userText), user);
});

test('Virtual scroll: mounted vs. emptied turn content', () => {
  mount('turn-model.html', 'turn-virtualized.html');
  const [model, virtualized] = dom.getChatTurns();
  assert.equal(dom.isTurnContentMounted(model), true);
  assert.equal(dom.isTurnContentMounted(virtualized), false);
});

test('Prompt box: native transport textarea, container and mic button', () => {
  mount('prompt-box.html');
  const native = dom.getNativePromptTextarea('[data-mcp-user-composer]');
  assert.ok(native, 'native prompt textarea found');
  assert.equal(native!.getAttribute('formcontrolname'), 'promptText');
  assert.ok(dom.getPromptBoxContainer(native!), 'textarea sits inside the prompt box container');
  assert.ok(dom.isInPromptBox(native!));
  assert.ok(dom.findSpeechToTextButton(), 'native Speech-to-text button found');
});

test('Pages: chat page detection', () => {
  assert.equal(dom.isOnChatPage(), true);
});

test('Rerun is taken from the latest reply or its user message, never from an earlier one', () => {
  const turn = (role: string, id: string, hasButton = true) =>
    `<ms-chat-turn><div data-turn-role="${role}"></div>${hasButton ? `<button name="rerun-button" id="${id}"></button>` : ''}</ms-chat-turn>`;
  const found = (...turns: string[]) => {
    happy.document.body.innerHTML = turns.join('');
    return dom.findRerunButton()?.id;
  };
  const earlier = turn('User', 'u1') + turn('Model', 'm1');
  assert.equal(found(earlier, turn('User', 'u2'), turn('Model', 'm2')), 'm2');
  assert.equal(found(earlier, turn('User', 'u2'), turn('Model', 'm2', false)), 'u2');
  assert.equal(found(earlier, turn('User', 'u2', false), turn('Model', 'm2', false)), undefined);
});

test('A click on Rerun is matched to the latest reply only, from the reply or its user message', () => {
  const turn = (role: string, id: string) =>
    `<ms-chat-turn id="${id}"><div data-turn-role="${role}"></div><button name="rerun-button"><i></i></button></ms-chat-turn>`;
  happy.document.body.innerHTML = turn('User', 'u1') + turn('Model', 'm1') + turn('User', 'u2') + turn('Model', 'm2');
  const rerunBy = (selector: string) => dom.getLatestReplyRerunBy(document.querySelector(selector)!)?.id;
  assert.equal(rerunBy('#m2 i'), 'm2');
  assert.equal(rerunBy('#u2 i'), 'm2');
  assert.equal(rerunBy('#m1 i'), undefined);
  assert.equal(rerunBy('#u1 i'), undefined);
  assert.equal(rerunBy('#m2 div'), undefined);
});

test('Code block: its text is found, and the block has the parts our styles use', () => {
  mount('turn-model.html');
  const block = document.querySelector(dom.AISTUDIO.codeBlock.sel)!;
  assert.ok(block.querySelector(dom.AISTUDIO.codeBlockHeader.sel));
  assert.match(dom.getCodeBlockText(block.querySelector(dom.AISTUDIO.codeBlockText.sel)!), /^\{"type"/);
});

test('a button made for the row under a message gets the styles of that row', () => {
  mount('turn-model.html');
  const [options] = dom.getTurnOptions();
  const [own, native] = [dom.createTurnButton(options, 'delete'), dom.getTurnOptionsButton(options)!];
  assert.equal(dom.getIconName(own), 'delete');
  for (const name of own.classList) assert.ok(native.classList.contains(name), name);
  assert.ok(own.getAttributeNames().some(name => name.startsWith('_ngcontent') && options.hasAttribute(name)));
});

test('Attachment card: name, kind and state', () => {
  mount('prompt-media-card.html');
  const [card] = dom.getPromptMediaCards();
  assert.deepEqual(dom.readPromptMediaCard(card), {
    name: 'Quote: "done"',
    kind: 'FILE',
    thumbnailUrl: undefined,
    tokenText: undefined,
    preparing: true,
    error: false,
  });
});
