// Run: pnpm -F @extension/content-script test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PromptMediaCardInfo } from '../aistudio/dom';
import { addCardDetails, type QueuedAttachmentSummary } from './prompt-attachments-bridge';

const item = (over: Partial<QueuedAttachmentSummary> = {}): QueuedAttachmentSummary => ({
  id: '1',
  kind: 'FILE',
  name: '',
  status: 'READY',
  isPreparing: false,
  hasError: false,
  ...over,
});
const card = (over: Partial<PromptMediaCardInfo> = {}): PromptMediaCardInfo => ({
  name: '',
  kind: 'FILE',
  preparing: false,
  error: false,
  ...over,
});
const details = (i: QueuedAttachmentSummary, c: PromptMediaCardInfo) => addCardDetails([i], [c])[0];

test('an attachment gets its name, kind, preview and token count from its card', () => {
  const got = details(
    item({ name: 'state.png', thumbnailUrl: 'a' }),
    card({ name: 'card.png', kind: 'IMAGE', thumbnailUrl: 'b', tokenText: '12 tokens' }),
  );
  assert.deepEqual([got.name, got.kind, got.thumbnailUrl, got.tokenText], ['card.png', 'IMAGE', 'b', '12 tokens']);
  assert.equal(details(item({ kind: 'YOUTUBE' }), card()).name, 'YouTube Video');
  assert.equal(details(item({ mimeType: 'text/plain' }), card({ name: 'Paste 1' })).isPastedText, true);
});

test('only a video waits for its card, an error on a card always counts', () => {
  assert.equal(details(item({ kind: 'VIDEO' }), card({ preparing: true })).isPreparing, true);
  assert.equal(details(item({ kind: 'IMAGE' }), card({ preparing: true })).isPreparing, false);
  assert.equal(details(item(), card({ error: true })).hasError, true);
});

test('cards that do not match the attachments one to one are not used', () => {
  const [got] = addCardDetails([item({ name: 'a.txt' })], [card({ name: 'x' }), card({ name: 'y' })]);
  assert.equal(got.name, 'a.txt');
});
