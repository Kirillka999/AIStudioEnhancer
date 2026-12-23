// Run: pnpm -F @extension/content-script test
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { RelayClient, normalizeRelayConfig } from './mcp-relay';

// The rule the page uses to decide that a call did not run and may be repeated (tool-turn-orchestrator.ts).
const NOT_RUN =
  /not connected to (?:mcp|any mcp) server|networkerror|failed to fetch|econnrefused|connection (?:closed|lost|refused)/i;

interface Request {
  path: string;
  headers: Headers;
  servers: Record<string, any> | null;
  body: any;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Answers like the relay; `call` handles POST /v1/mcp/call. Returns the requests made. */
function mockRelay(
  tools: Record<string, string[]>,
  call: (r: Request) => Response = () => json({ isError: false, result: 1 }),
) {
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const list = headers.get('X-MCP-Servers');
    const request: Request = {
      path: String(input).replace('https://relay.test', ''),
      headers,
      servers: list ? JSON.parse(Buffer.from(list, 'base64').toString('utf8')) : null,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    requests.push(request);
    if (request.path === '/v1/mcp/call') return call(request);
    const names = Object.keys(request.servers ?? {}).flatMap(name => tools[name] ?? []);
    return json({ tools: names.map(name => ({ name, description: '', parameters: { type: 'object' } })) });
  };
  return requests;
}

const server = (name: string, extra = {}) => ({
  name,
  url: `https://${name}.test/mcp`,
  type: 'http',
  headers: {},
  ...extra,
});

function client(servers: unknown[], onDropped?: () => void): RelayClient {
  const relay = new RelayClient(onDropped);
  relay.setConfig(normalizeRelayConfig({ url: 'https://relay.test/', apiKey: 'relay-key', servers }));
  return relay;
}

test('settings: malformed servers are dropped, the address loses its trailing slash', () => {
  const config = normalizeRelayConfig({
    url: ' https://relay.test// ',
    servers: [
      server('a'),
      server('a'),
      server('has.dot'),
      { name: 'b', url: 'file:///x' },
      null,
      server('c', { type: '?' }),
    ],
  });
  assert.equal(config.url, 'https://relay.test');
  assert.deepEqual(
    config.servers.map(s => [s.name, s.type, s.enabled]),
    [
      ['a', 'http', true],
      ['c', 'http', true],
    ],
  );
  assert.deepEqual(normalizeRelayConfig(undefined), { url: '', apiKey: '', servers: [] });
});

test('tools: one request per enabled server, names get the server prefix, failures are per server', async () => {
  const requests = mockRelay({ a: ['search'], b: ['search'] });
  const relay = client([
    server('a', { headers: { Authorization: 'Bearer ключ' } }),
    server('b'),
    server('down'),
    server('off', { enabled: false }),
  ]);
  const list = await relay.getTools(true);
  assert.deepEqual(
    list.tools.map(t => t.name),
    ['a.search', 'b.search'],
  );
  assert.deepEqual(Object.keys(list.errors), ['down']);
  assert.deepEqual(
    requests.map(r => Object.keys(r.servers!)),
    [['a'], ['b'], ['down']],
  );
  assert.deepEqual(requests[0].servers!.a.headers, { Authorization: 'Bearer ключ' });

  await relay.getTools();
  assert.equal(requests.length, 3, 'the list is kept');
});

test('the relay key goes to the relay only', async () => {
  const requests = mockRelay({ a: ['x'] });
  const relay = client([server('a')]);
  await relay.getTools(true);
  await relay.callTool('a.x', {});
  for (const r of requests) {
    assert.equal(r.headers.get('X-MCP-API-Key'), 'relay-key');
    assert.ok(!JSON.stringify([r.servers, r.body]).includes('relay-key'));
  }
});

test('call: sends the original tool name and converts the answer', async () => {
  const requests = mockRelay({}, r =>
    r.body.tool === 'bad' ? json({ isError: true, error: 'nope' }) : json({ isError: false, result: { n: 4 } }),
  );
  const relay = client([server('a', { type: 'sse' })]);
  assert.deepEqual(await relay.callTool('a.ns.add', { x: 1 }, 30_000), {
    content: [{ type: 'text', text: '{"n":4}' }],
    isError: false,
  });
  assert.deepEqual(requests.at(-1)!.body, {
    server: { name: 'a', url: 'https://a.test/mcp', type: 'sse', headers: {} },
    tool: 'ns.add',
    arguments: { x: 1 },
    timeout: 30,
  });
  assert.deepEqual(await relay.callTool('a.bad', {}), { content: [{ type: 'text', text: 'nope' }], isError: true });
});

test('call: only failures before the tool ran look repeatable', async () => {
  const failure = async (respond: () => Response) => {
    const requests = mockRelay({}, respond);
    const error = await client([server('a')])
      .callTool('a.x', {})
      .then(
        () => assert.fail(),
        (e: Error) => e.message,
      );
    assert.equal(requests.filter(r => r.path === '/v1/mcp/call').length, 1, 'never sent twice');
    return error;
  };
  assert.match(await failure(() => json({ detail: 'Failed to connect' }, 502)), NOT_RUN);
  for (const respond of [
    () => new Response('<html>Bad Gateway</html>', { status: 502 }),
    () => json({ detail: 'boom' }, 500),
    () => new Response('oops'),
    () => {
      throw new TypeError('Failed to fetch');
    },
  ]) {
    const message = await failure(respond);
    assert.doesNotMatch(message, NOT_RUN);
    assert.match(message, /may or may not have run/);
  }
  assert.match(await failure(() => json({ detail: 'bad' }, 400)), /did not run/);
});

test('call: a dead relay is noticed before the tool is sent', async () => {
  let dropped = 0;
  const paths: string[] = [];
  globalThis.fetch = async input => {
    paths.push(String(input));
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(client([server('a')], () => dropped++).callTool('a.x', {}), NOT_RUN);
  assert.equal(dropped, 1);
  assert.deepEqual(paths, ['https://relay.test/v1/mcp/tools']);
});

test('call: unknown and switched-off servers are refused without a request', async () => {
  const requests = mockRelay({});
  const relay = client([server('off', { enabled: false })]);
  await assert.rejects(relay.callTool('off.x', {}), /did not run/);
  await assert.rejects(relay.callTool('x', {}), /did not run/);
  assert.equal(requests.length, 0);
});

test('connect: tells a relay from another web page', async () => {
  globalThis.fetch = async () => new Response('<html></html>');
  await assert.rejects(client([]).connect(), /no MCP relay/);
  await assert.rejects(new RelayClient().connect(), /Enter the MCP relay address/);
  mockRelay({});
  await client([]).connect();
});
