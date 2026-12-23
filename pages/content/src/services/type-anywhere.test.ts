// Run: pnpm -F @extension/content-script test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';

const win = new Window({ url: 'https://aistudio.google.com/prompts/new_chat' });
Object.assign(globalThis, { window: win, document: win.document, localStorage: win.localStorage });
const { isTextKey } = await import('./type-anywhere.service');

const press = (
  key: string,
  mods: Partial<Record<'ctrl' | 'meta' | 'alt' | 'shift' | 'altGraph', true>> = {},
  code = '',
) =>
  isTextKey({
    key,
    code,
    ctrlKey: Boolean(mods.ctrl),
    metaKey: Boolean(mods.meta),
    altKey: Boolean(mods.alt),
    shiftKey: Boolean(mods.shift),
    getModifierState: name => name === 'AltGraph' && Boolean(mods.altGraph),
  });

test('characters are typed, in any script', () => {
  for (const key of ['a', 'Я', '/', '7', '漢', 'Dead']) assert.equal(press(key), true, key);
  assert.equal(press('A', { shift: true }), true);
  assert.equal(press('@', { ctrl: true, alt: true, altGraph: true }), true);
});

test('shortcuts, Space and control keys are left alone', () => {
  for (const key of [' ', 'Enter', 'Tab', 'Escape', 'ArrowDown', 'Backspace', 'F5', 'Shift']) {
    assert.equal(press(key), false, key);
  }
  assert.equal(press('c', { meta: true }), false);
  assert.equal(press('f', { ctrl: true }), false);
  assert.equal(press('d', { alt: true }), false);
});

test('paste is recognised on every layout', () => {
  assert.equal(press('v', { ctrl: true }), true);
  assert.equal(press('v', { meta: true }), true);
  assert.equal(press('V', { ctrl: true, shift: true }), true);
  assert.equal(press('м', { meta: true }, 'KeyV'), true);
  assert.equal(press('k', { ctrl: true }, 'KeyV'), false, 'Dvorak Ctrl+K');
  assert.equal(press('Insert', { shift: true }), true);
});
