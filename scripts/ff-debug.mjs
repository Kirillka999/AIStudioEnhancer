#!/usr/bin/env node
/**
 * CLI client for scripts/dev-debug-server.mjs.
 *
 * Examples:
 *   node scripts/ff-debug.mjs status
 *   node scripts/ff-debug.mjs tabs
 *   node scripts/ff-debug.mjs state
 *   node scripts/ff-debug.mjs logs
 *   node scripts/ff-debug.mjs health        # AI Studio compatibility probes + Markdown report
 *   node scripts/ff-debug.mjs tree "main" 4
 *   node scripts/ff-debug.mjs query "textarea, button" 20
 *   node scripts/ff-debug.mjs html ".prompt-box-container"
 *   node scripts/ff-debug.mjs shadow "#mcp-composer-bar-host" "button"
 *   node scripts/ff-debug.mjs screenshot /tmp/aistudio.png
 */
import fs from 'node:fs';

const BASE = `http://127.0.0.1:${process.env.DEV_DEBUG_PORT || 7082}`;
const [command, ...args] = process.argv.slice(2);

async function postCmd(payload) {
  const res = await fetch(`${BASE}/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!data.ok) {
    console.error('Error:', data.error);
    process.exit(1);
  }
  return data.result;
}

async function main() {
  if (!command || command === 'status') {
    const res = await fetch(`${BASE}/status`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (command === 'tabs') {
    const result = await postCmd({ action: 'tabs' });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'screenshot') {
    const outPath = args[0] || '/tmp/aistudio-debug.png';
    const result = await postCmd({ action: 'screenshot' });
    const base64 = String(result.dataUrl || '').replace(/^data:image\/png;base64,/, '');
    fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
    console.log(JSON.stringify({ saved: outPath, bytes: fs.statSync(outPath).size, tab: result.tab }, null, 2));
    return;
  }

  if (command === 'query') {
    const [selector, limitArg] = args;
    const result = await postCmd({
      action: 'query',
      params: { selector: selector || '*', limit: limitArg ? Number(limitArg) : 25, includeRect: true },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'tree') {
    const [selector, maxDepthArg, maxChildrenArg] = args;
    const result = await postCmd({
      action: 'tree',
      params: {
        selector: selector || 'body',
        maxDepth: maxDepthArg ? Number(maxDepthArg) : 5,
        maxChildren: maxChildrenArg ? Number(maxChildrenArg) : 40,
      },
    });
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'html') {
    const [selector, maxCharsArg] = args;
    const result = await postCmd({
      action: 'html',
      params: { selector: selector || 'body', outer: true, maxChars: maxCharsArg ? Number(maxCharsArg) : 20000 },
    });
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'shadow') {
    const [hostSelector, selector, maxDepthArg] = args;
    const result = await postCmd({
      action: 'shadow',
      params: {
        hostSelector: hostSelector || '#mcp-composer-bar-host',
        selector: selector || undefined,
        maxDepth: maxDepthArg ? Number(maxDepthArg) : 5,
      },
    });
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'health') {
    const result = await postCmd({ action: 'health' });
    console.log(result.report);
    return;
  }

  if (command === 'state' || command === 'logs') {
    const result = await postCmd({ action: command });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'raw') {
    const payload = JSON.parse(args[0] || '{}');
    const result = await postCmd(payload);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.error(`Unknown command: ${command}`);
  process.exit(1);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
