// Run: pnpm -F @extension/content-script test
import assert from 'node:assert/strict';
import { test } from 'node:test';

(globalThis as unknown as { window: unknown }).window = { location: { origin: 'https://aistudio.google.com' } };
const { isNewChatToSavedPromptTransition, isSamePathname } = await import('./aistudio-url');

const base = 'https://aistudio.google.com/prompts';

test('Drive autosave of a new chat is recognised', () => {
  assert.equal(isNewChatToSavedPromptTransition(`${base}/new_chat`, `${base}/1AbCdEf`), true);
  assert.equal(isNewChatToSavedPromptTransition(`${base}/new_chat/`, `${base}/1AbCdEf?model=x`), true);
});

test('switching between saved chats or back to new_chat is navigation', () => {
  assert.equal(isNewChatToSavedPromptTransition(`${base}/1AbCdEf`, `${base}/2XyZ`), false);
  assert.equal(isNewChatToSavedPromptTransition(`${base}/1AbCdEf`, `${base}/new_chat`), false);
  assert.equal(isNewChatToSavedPromptTransition(`${base}/new_chat`, `${base}/new_chat`), false);
});

test('query and hash changes keep the same chat', () => {
  assert.equal(isSamePathname(`${base}/1AbCdEf`, `${base}/1AbCdEf?model=gemini#x`), true);
  assert.equal(isSamePathname(`${base}/1AbCdEf`, `${base}/2XyZ`), false);
});
