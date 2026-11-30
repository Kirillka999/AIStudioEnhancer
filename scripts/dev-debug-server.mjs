#!/usr/bin/env node
/**
 * Local dev-only debug bridge server for inspecting open Google AI Studio tabs.
 *
 * Binds exclusively to 127.0.0.1:7082:
 *   - WebSocket ws://127.0.0.1:7082?role=background <- background script
 *   - WebSocket ws://127.0.0.1:7082?role=content    <- AI Studio content script
 *   - HTTP      http://127.0.0.1:7082/status
 *   - HTTP      http://127.0.0.1:7082/cmd  (POST JSON { action, params, tabId? })
 */
import http from 'node:http';
import { WebSocketServer } from '../packages/hmr/node_modules/ws/wrapper.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.DEV_DEBUG_PORT || 7082);
const REQUEST_TIMEOUT_MS = 15_000;

const BACKGROUND_ACTIONS = new Set(['tabs', 'screenshot', 'reload-tab']);

const sockets = {
  background: null,
  content: null,
};
const connectedAt = {
  background: null,
  content: null,
};

let nextId = 1;
const pending = new Map();

function sendToRole(role, payload) {
  return new Promise((resolve, reject) => {
    const sock = sockets[role];
    if (!sock || sock.readyState !== 1) {
      reject(new Error(`Extension '${role}' is not connected to dev debug server.`));
      return;
    }
    const id = String(nextId++);
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out after ${REQUEST_TIMEOUT_MS}ms waiting for '${role}' response.`));
    }, REQUEST_TIMEOUT_MS);

    pending.set(id, { resolve, reject, timer, role });
    sock.send(JSON.stringify({ id, ...payload }));
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

function json(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (req.method === 'GET' && url.pathname === '/status') {
      return json(res, 200, {
        background: {
          connected: Boolean(sockets.background && sockets.background.readyState === 1),
          connectedAt: connectedAt.background,
        },
        content: {
          connected: Boolean(sockets.content && sockets.content.readyState === 1),
          connectedAt: connectedAt.content,
        },
        port: PORT,
      });
    }

    if (req.method === 'POST' && url.pathname === '/cmd') {
      const body = await readBody(req);
      const role = BACKGROUND_ACTIONS.has(body.action) ? 'background' : 'content';
      const result = await sendToRole(role, body);
      return json(res, 200, { ok: true, result });
    }

    json(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    json(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const role = url.searchParams.get('role') === 'content' ? 'content' : 'background';

  if (sockets[role] && sockets[role] !== ws && sockets[role].readyState === 1) {
    try {
      sockets[role].close();
    } catch {
      // ignore
    }
  }
  sockets[role] = ws;
  connectedAt[role] = new Date().toISOString();
  console.log(`[DevDebug] ${role} connected at ${connectedAt[role]}`);

  ws.on('message', raw => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || `Extension '${role}' debug command failed`));
      }
    } catch (err) {
      console.error('[DevDebug] Failed to parse message:', err);
    }
  });

  ws.on('close', () => {
    if (sockets[role] === ws) {
      sockets[role] = null;
      connectedAt[role] = null;
      for (const [id, entry] of pending.entries()) {
        if (entry.role === role) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`Extension '${role}' disconnected`));
          pending.delete(id);
        }
      }
      console.log(`[DevDebug] ${role} disconnected`);
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[DevDebug] Listening on http://${HOST}:${PORT} (ws://${HOST}:${PORT})`);
});
