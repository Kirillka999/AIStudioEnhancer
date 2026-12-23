// Run: pnpm -F @extension/content-script test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Window } from 'happy-dom';

const win = new Window({ url: 'https://aistudio.google.com/prompts/test-chat' });
Object.assign(globalThis, {
  window: win,
  document: win.document,
  localStorage: win.localStorage,
  MutationObserver: win.MutationObserver,
  requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
});
const { messageButtonsService, DELETE_BUTTON_CLASS } = await import('./message-buttons.service');
const { useUIStore } = await import('../stores/ui.store');

const body = win.document.body as unknown as HTMLElement;
const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../aistudio/__fixtures__', name), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const buttons = () => Array.from(body.querySelectorAll<HTMLElement>(`.${DELETE_BUTTON_CLASS}`));

body.innerHTML = fixture('turn-user.html') + fixture('turn-model.html');
let menusOpened = 0;
let deleted = 0;
/** Like AI Studio: ⋮ opens a menu a moment later, and an item closes it. */
body.addEventListener('click', event => {
  if (!(event.target as Element).closest('ms-chat-turn-options')) return;
  menusOpened++;
  setTimeout(() => {
    const overlay = win.document.createElement('div') as unknown as HTMLElement;
    overlay.className = 'cdk-overlay-container';
    overlay.innerHTML =
      '<div role="menu"><button role="menuitem"><span class="material-symbols-outlined"> content_copy </span></button>' +
      '<button role="menuitem"><span class="material-symbols-outlined"> delete </span></button></div>';
    overlay.querySelectorAll('button')[1].addEventListener('click', () => {
      deleted++;
      overlay.remove();
    });
    body.append(overlay);
  }, 5);
});
messageButtonsService.initialize();

test('Delete sits right before ⋮ under user and model messages, once', async () => {
  assert.equal(buttons().length, 2);
  body.append(win.document.createElement('p') as unknown as Node);
  await tick();
  assert.equal(buttons().length, 2);
  for (const btn of buttons()) assert.equal(btn.nextElementSibling?.tagName.toLowerCase(), 'ms-chat-turn-options');
});

test('when AI Studio creates the buttons of a row anew, ours is not left behind', async () => {
  const options = body.querySelector('ms-chat-turn-options')!;
  const row = options.parentElement!;
  options.remove();
  await tick();
  assert.equal(buttons().length, 1);
  row.append(options.cloneNode(true));
  await tick();
  assert.equal(buttons().length, 2);
  assert.equal(row.querySelectorAll(`.${DELETE_BUTTON_CLASS}`).length, 1);
});

test('a message is deleted by the second click only', async () => {
  const [btn] = buttons();
  btn.click();
  await tick();
  assert.deepEqual([menusOpened, deleted, btn.title], [0, 0, 'Click again to delete']);
  btn.click();
  for (let i = 0; i < 50 && deleted === 0; i++) await tick();
  assert.deepEqual([menusOpened, deleted, btn.title], [1, 1, 'Delete']);
});

test('without the second click the button goes back to normal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const [btn] = buttons();
  btn.click();
  t.mock.timers.tick(3000);
  assert.equal(btn.title, 'Delete');
  btn.click();
  assert.equal(btn.title, 'Click again to delete');
  assert.equal(deleted, 1);
  t.mock.timers.tick(3000);
});

test('switching the toggle off removes the buttons', () => {
  useUIStore.getState().setBetterMessageButtonsEnabled(false);
  assert.equal(buttons().length, 0);
});
