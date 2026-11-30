/**
 * Dev-only debug bridge for background script.
 * Connects to scripts/dev-debug-server.mjs (ws://127.0.0.1:7082) ONLY in dev builds
 * and routes DOM/state inspection commands to the open Google AI Studio tab.
 */

const DEBUG_WS_URL = 'ws://127.0.0.1:7082';
const RECONNECT_DELAY_MS = 3000;

interface DebugRequest {
  id: string;
  action: string;
  params?: Record<string, unknown>;
  tabId?: number;
}

async function listAiStudioTabs(): Promise<chrome.tabs.Tab[]> {
  const tabs = await chrome.tabs.query({ url: '*://*.aistudio.google.com/*' });
  return tabs.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
  });
}

async function resolveTargetTab(tabId?: number): Promise<chrome.tabs.Tab> {
  const tabs = await listAiStudioTabs();
  if (tabId !== undefined) {
    const exact = tabs.find(t => t.id === tabId);
    if (!exact) throw new Error(`No AI Studio tab found with id=${tabId}`);
    return exact;
  }
  if (tabs.length === 0) {
    throw new Error('No open Google AI Studio tab found. Open https://aistudio.google.com in Firefox.');
  }
  return tabs[0];
}

async function handleDebugRequest(req: DebugRequest): Promise<unknown> {
  if (req.action === 'tabs') {
    const tabs = await listAiStudioTabs();
    return tabs.map(t => ({
      id: t.id,
      title: t.title,
      url: t.url,
      active: t.active,
      windowId: t.windowId,
      lastAccessed: t.lastAccessed,
    }));
  }

  const tab = await resolveTargetTab(req.tabId);
  if (tab.id == null) throw new Error('Target AI Studio tab has no id');

  if (req.action === 'reload-tab') {
    await chrome.tabs.reload(tab.id);
    return { reloaded: true, tab: { id: tab.id, url: tab.url } };
  }

  if (req.action === 'screenshot') {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    return {
      dataUrl,
      tab: { id: tab.id, title: tab.title, url: tab.url, active: tab.active },
    };
  }

  const response = await new Promise<any>((resolve, reject) => {
    const api = (globalThis as any).browser?.tabs?.sendMessage;
    if (typeof api === 'function') {
      Promise.resolve(
        api(tab.id, {
          type: 'dev-debug:cmd',
          action: req.action,
          params: req.params ?? {},
        }),
      ).then(resolve, reject);
      return;
    }
    chrome.tabs.sendMessage(
      tab.id!,
      {
        type: 'dev-debug:cmd',
        action: req.action,
        params: req.params ?? {},
      },
      res => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) reject(new Error(lastErr.message));
        else resolve(res);
      },
    );
  });

  if (!response?.ok) {
    throw new Error(
      response?.error || `Content script failed to handle '${req.action}' (raw response: ${JSON.stringify(response)})`,
    );
  }
  return response.result;
}

export function initDevDebugBridge(): void {
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleReconnect = () => {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, RECONNECT_DELAY_MS);
  };

  const connect = () => {
    try {
      ws = new WebSocket(DEBUG_WS_URL);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.addEventListener('message', async ev => {
      let req: DebugRequest;
      try {
        req = JSON.parse(String(ev.data)) as DebugRequest;
      } catch {
        return;
      }
      try {
        const result = await handleDebugRequest(req);
        ws?.send(JSON.stringify({ id: req.id, ok: true, result }));
      } catch (err) {
        ws?.send(
          JSON.stringify({
            id: req.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    });

    ws.addEventListener('close', () => {
      ws = null;
      scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // Quietly reconnect if the debug server isn't running yet
      try {
        ws?.close();
      } catch {
        // ignore
      }
    });
  };

  connect();
}
