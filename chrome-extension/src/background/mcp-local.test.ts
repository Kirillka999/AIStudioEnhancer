// Run: pnpm -F @extension/content-script test
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import { LocalClient } from './mcp-local';

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

type Answer = { result: unknown } | { error: { code: number; message: string } } | null;

/** A Streamable HTTP server. `answer` handles everything but the handshake; null leaves the request unanswered. */
async function mockServer(answer: (method: string, params: any) => Answer) {
  const methods: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method !== 'POST') return void res.writeHead(405).end();
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return void res.writeHead(202).end();
    methods.push(method);
    const reply =
      method === 'initialize'
        ? {
            result: {
              protocolVersion: params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'mock', version: '1' },
            },
          }
        : answer(method, params);
    if (!reply) return;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...reply }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const stop = () => {
    server.closeAllConnections();
    server.close();
  };
  closers.push(stop);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, methods, stop };
}

function client(url: string, onDropped?: () => void): LocalClient {
  const local = new LocalClient(onDropped);
  local.setConfig(url, 'streamable-http');
  closers.push(() => void local.disconnect());
  return local;
}

const text = (value: string) => ({ result: { content: [{ type: 'text', text: value }] } });

test('connects on demand, once, and lists and calls tools', async () => {
  const server = await mockServer((method, params) =>
    method === 'tools/list'
      ? { result: { tools: [{ name: 'a', inputSchema: { type: 'object' } }] } }
      : text(`${params.name} ${JSON.stringify(params.arguments)}`),
  );
  const local = client(server.url);
  const [tools, result] = await Promise.all([local.getTools(), local.callTool('a', { x: 1 })]);
  assert.deepEqual(tools, [{ name: 'a', description: '', input_schema: { type: 'object' } }]);
  assert.deepEqual(result, { content: [{ type: 'text', text: 'a {"x":1}' }] });
  assert.equal(server.methods.filter(m => m === 'initialize').length, 1);
});

test('a new address replaces the connection', async () => {
  const [first, second] = [await mockServer(() => text('first')), await mockServer(() => text('second'))];
  const local = client(first.url);
  await local.connect();
  local.setConfig(second.url, 'streamable-http');
  assert.deepEqual(await local.callTool('a', {}), text('second').result);
});

test('health: an error is an answer, and a dead server is noticed', async () => {
  const server = await mockServer(() => ({ error: { code: -32601, message: 'Method not found' } }));
  const local = client(server.url);
  assert.equal(await local.isHealthy(), false, 'not connected yet');
  await local.connect();
  assert.equal(await local.isHealthy(), true);
  server.stop();
  assert.equal(await local.isHealthy(), false);
});

test('a call that cannot reach the server says that nothing was sent', async () => {
  const server = await mockServer(() => text(''));
  server.stop();
  await assert.rejects(client(server.url).callTool('a', {}), /^Error: Not connected to MCP server: /);
});

test('a call that times out is not repeated and does not count as a lost connection', async () => {
  let dropped = 0;
  const server = await mockServer(method => (method === 'ping' ? { result: {} } : null));
  const local = client(server.url, () => dropped++);
  await assert.rejects(local.callTool('slow', {}, 200), /MCP error -32001/);
  assert.equal(server.methods.filter(m => m === 'tools/call').length, 1);
  assert.equal(dropped, 0);
});

test('a server lost during a call is reported', async () => {
  let dropped = 0;
  const server = await mockServer(method => {
    if (method === 'tools/call') setTimeout(() => server.stop(), 10);
    return null;
  });
  await assert.rejects(client(server.url, () => dropped++).callTool('a', {}), e => !/Not connected/.test(String(e)));
  assert.equal(dropped, 1);
});

test('the address has to fit the connection type', async () => {
  const local = new LocalClient();
  local.setConfig('http://localhost:1', 'websocket');
  await assert.rejects(local.connect(), /ws:\/\//);
});
