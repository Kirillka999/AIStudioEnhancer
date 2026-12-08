#!/usr/bin/env node
/**
 * Capture DOM fixtures from the live AI Studio tab (via the dev debug bridge) for
 * `pages/content/src/aistudio/dom.test.ts`.
 *
 * Usage (dev build loaded, `pnpm dev:debug` running, an AI Studio chat open):
 *   node scripts/capture-aistudio-fixtures.mjs idle         # Run button idle, chat turns, prompt box
 *   node scripts/capture-aistudio-fixtures.mjs generating   # run WHILE Gemini is generating a reply
 *
 * The idle capture needs a chat containing: a user message, a model text reply, and a thinking-model
 * thought block. When AI Studio changes its markup, re-capture, run the tests, and fix `aistudio/dom.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = `http://127.0.0.1:${process.env.DEV_DEBUG_PORT || 7082}`;
const OUT = path.resolve(import.meta.dirname, '../pages/content/src/aistudio/__fixtures__');
const mode = process.argv[2] || 'idle';

async function cmd(payload) {
  const res = await fetch(`${BASE}/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error);
  return data.result;
}

async function html(selector, index = 0, maxChars = 200000) {
  const r = await cmd({ action: 'html', params: { selector, index, maxChars } });
  return r.html;
}

/** Index of the smallest turn matching a predicate on its outerHTML (keeps fixtures small). */
async function findTurnIndex(predicate) {
  const { total } = await cmd({ action: 'query', params: { selector: 'ms-chat-turn', limit: 1 } });
  let best = -1;
  let bestLen = Infinity;
  for (let i = total - 1; i >= 0; i--) {
    const h = await html('ms-chat-turn', i);
    if (predicate(h) && h.length < bestLen) {
      best = i;
      bestLen = h.length;
    }
  }
  return best;
}

function save(name, content) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, name), `${content}\n`);
  console.log(`saved ${name} (${content.length} chars)`);
}

if (mode === 'generating') {
  save('run-button-generating.html', await html('ms-run-button'));
} else {
  save('run-button-idle.html', await html('ms-run-button'));
  save('prompt-box.html', await html('ms-prompt-box'));

  const userIdx = await findTurnIndex(h => h.includes('data-turn-role="User"') && h.includes('ms-text-chunk'));
  const modelIdx = await findTurnIndex(
    h => h.includes('data-turn-role="Model"') && !h.includes('thought-activity-host') && h.includes('ms-text-chunk'),
  );
  const thoughtIdx = await findTurnIndex(h => /<ms-chat-turn[^>]*thought-activity-host/.test(h));
  const virtualIdx = await findTurnIndex(h => /class="turn-content[^"]*"[^>]*>\s*<!---->\s*<\/div>/.test(h));

  for (const [name, idx] of [
    ['turn-user.html', userIdx],
    ['turn-model.html', modelIdx],
    ['turn-thought.html', thoughtIdx],
    ['turn-virtualized.html', virtualIdx],
  ]) {
    if (idx < 0) console.warn(`not found in this chat: ${name}`);
    else save(name, await html('ms-chat-turn', idx));
  }
}
