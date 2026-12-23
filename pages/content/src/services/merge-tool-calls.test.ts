// Run: pnpm -F @extension/content-script test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeToolCalls } from './merge-tool-calls';

const call = (functionName: string, callId: string, blockEl: string | null = null) => ({
  blockEl,
  meta: { functionName, callId },
});

test('no card rendered yet: every call comes from the capture', () => {
  const captured = [call('a', '1'), call('b', '2')];
  assert.deepEqual(mergeToolCalls([], captured), captured);
});

test('partly rendered reply: rendered cards are kept, nothing is lost or run twice', () => {
  const merged = mergeToolCalls([call('a', '1', 'card-a')], [call('a', '1'), call('b', '2'), call('b', '3')]);
  assert.deepEqual(
    merged.map(c => [c.meta.functionName, c.meta.callId, c.blockEl]),
    [
      ['a', '1', 'card-a'],
      ['b', '2', null],
      ['b', '3', null],
    ],
  );
});

test('fully rendered reply, or no capture: the DOM calls are used as they are', () => {
  const dom = [call('a', '1', 'card-a')];
  assert.equal(mergeToolCalls(dom, [call('a', '1')]), dom);
  assert.equal(mergeToolCalls(dom, []), dom);
});
