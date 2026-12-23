/**
 * Dev-only DOM & state inspector for Google AI Studio content script.
 * Only loaded in development builds (MODE === 'development').
 */
import { useConnectionStore } from '../stores/connection.store';
import { useToolStore } from '../stores/tool.store';
import { useUIStore } from '../stores/ui.store';
import { composerBridge } from '../services/composer-bridge';
import { promptAttachmentsBridge } from '../services/prompt-attachments-bridge';
import { customSttService } from '../services/custom-stt.service';
import { abTestBlockerService } from '../services/ab-test-blocker.service';
import { quoteSelectionService } from '../services/quote-selection.service';
import { toolTurnOrchestrator } from '../services/tool-turn-orchestrator';
import { networkResponseStore } from '../services/network-response-store';
import { runSettingsUiService } from '../components/runSettings/RunSettingsInjector';
import { getRunSettingsHost } from '../aistudio/dom';
import { health } from '../aistudio/health';
import { mcpClient } from '../core/mcp-client';
import { systemInstructionsService } from '../services/system-instructions.service';

interface LogEntry {
  ts: string;
  level: 'error' | 'warn' | 'pageerror';
  message: string;
}

const MAX_LOGS = 100;
const logs: LogEntry[] = [];

function pushLog(level: LogEntry['level'], args: unknown[]): void {
  const message = args
    .map(a => {
      if (a instanceof Error) return `${a.name}: ${a.message}`;
      if (typeof a === 'string') return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(' ')
    .slice(0, 1000);
  logs.push({ ts: new Date().toISOString(), level, message });
  if (logs.length > MAX_LOGS) logs.shift();
}

function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return true;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function describeElement(
  el: Element,
  opts: { includeRect?: boolean; includeHtml?: boolean; includeStyles?: string[] } = {},
) {
  const attrs: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) {
    if (attr.name === 'class' || attr.name === 'id') continue;
    attrs[attr.name] = attr.value.slice(0, 200);
  }

  const info: Record<string, unknown> = {
    tag: el.tagName.toLowerCase(),
    id: el.id || undefined,
    classes: el.className && typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [],
    attrs,
    text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    visible: isVisible(el),
    hasShadowRoot: Boolean(el.shadowRoot),
    childCount: el.children.length,
  };

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    info.value = el.value.slice(0, 300);
    info.disabled = el.disabled;
  } else if (el instanceof HTMLButtonElement) {
    info.disabled = el.disabled;
  }

  if (opts.includeRect) {
    const r = el.getBoundingClientRect();
    info.rect = {
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }

  if (opts.includeStyles && opts.includeStyles.length > 0) {
    const cs = getComputedStyle(el);
    const styles: Record<string, string> = {};
    for (const prop of opts.includeStyles) {
      styles[prop] = cs.getPropertyValue(prop);
    }
    info.styles = styles;
  }

  if (opts.includeHtml) {
    info.outerHTML = el.outerHTML.slice(0, 4000);
  }

  return info;
}

const KEY_ATTRS = [
  'role',
  'aria-label',
  'placeholder',
  'data-turn-role',
  'data-test-id',
  'data-testid',
  'type',
  'name',
  'mattooltip',
];

function formatNodeLine(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : '';
  const cls =
    el.className && typeof el.className === 'string'
      ? el.className
          .trim()
          .split(/\s+/)
          .filter(c => c && !c.startsWith('ng-tns-') && !c.startsWith('ng-star-'))
          .slice(0, 4)
          .map(c => `.${c}`)
          .join('')
      : '';
  const attrs: string[] = [];
  for (const name of KEY_ATTRS) {
    const v = el.getAttribute(name);
    if (v) attrs.push(`${name}="${v.slice(0, 60)}"`);
  }
  if (el.shadowRoot) attrs.push('[shadowRoot]');
  const attrStr = attrs.length ? ` [${attrs.join(' ')}]` : '';

  // Direct text nodes only so parent elements don't repeat children's text
  const directText = Array.from(el.childNodes)
    .filter(n => n.nodeType === Node.TEXT_NODE)
    .map(n => (n.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 80);
  const textStr = directText ? ` "${directText}"` : '';

  return `<${tag}${id}${cls}${attrStr}>${textStr}`;
}

function buildTree(root: Element | ShadowRoot, maxDepth: number, maxChildren: number): string {
  const lines: string[] = [];
  const walk = (node: Element | ShadowRoot, depth: number) => {
    if (node instanceof Element) {
      lines.push(`${'  '.repeat(depth)}${formatNodeLine(node)}`);
      if (depth >= maxDepth) {
        if (node.children.length > 0) {
          lines.push(`${'  '.repeat(depth + 1)}… (${node.children.length} children)`);
        }
        return;
      }
    }
    const children = Array.from(node.children);
    const shown = children.slice(0, maxChildren);
    for (const child of shown) {
      walk(child, node instanceof ShadowRoot ? depth : depth + 1);
    }
    if (children.length > maxChildren) {
      lines.push(`${'  '.repeat(depth + 1)}… (+${children.length - maxChildren} more siblings)`);
    }
  };
  walk(root, 0);
  return lines.join('\n');
}

async function handleCommand(action: string, params: Record<string, unknown> = {}): Promise<unknown> {
  switch (action) {
    case 'query': {
      const selector = String(params.selector || '*');
      const limit = Number(params.limit || 25);
      const root: ParentNode = params.shadowHost
        ? (document.querySelector(String(params.shadowHost))?.shadowRoot ?? document)
        : document;
      const matches = Array.from(root.querySelectorAll(selector));
      return {
        selector,
        total: matches.length,
        shown: Math.min(matches.length, limit),
        elements: matches.slice(0, limit).map(el =>
          describeElement(el, {
            includeRect: params.includeRect !== false,
            includeHtml: Boolean(params.includeHtml),
            includeStyles: Array.isArray(params.includeStyles) ? (params.includeStyles as string[]) : undefined,
          }),
        ),
      };
    }

    case 'tree': {
      const selector = String(params.selector || 'body');
      const maxDepth = Number(params.maxDepth ?? 5);
      const maxChildren = Number(params.maxChildren ?? 40);
      const el = document.querySelector(selector);
      if (!el) throw new Error(`No element matched selector: ${selector}`);
      return buildTree(el, maxDepth, maxChildren);
    }

    case 'html': {
      const selector = String(params.selector || 'body');
      const outer = params.outer !== false;
      const maxChars = Number(params.maxChars ?? 20000);
      // `index` picks the n-th match (negative counts from the end), e.g. the last chat turn.
      const all = document.querySelectorAll(selector);
      const idx = Number(params.index ?? 0);
      const el = all[idx < 0 ? all.length + idx : idx];
      if (!el) throw new Error(`No element matched selector: ${selector} (index ${idx}, ${all.length} matches)`);
      const raw = outer ? el.outerHTML : el.innerHTML;
      return {
        selector,
        totalLength: raw.length,
        truncated: raw.length > maxChars,
        html: raw.slice(0, maxChars),
      };
    }

    case 'shadow': {
      const hostSelector = String(params.hostSelector || '#mcp-composer-bar-host');
      const host = document.querySelector(hostSelector);
      if (!host) throw new Error(`No shadow host matched: ${hostSelector}`);
      if (!host.shadowRoot) throw new Error(`Element ${hostSelector} has no open shadowRoot`);
      if (params.selector) {
        const selector = String(params.selector);
        const matches = Array.from(host.shadowRoot.querySelectorAll(selector));
        return {
          hostSelector,
          selector,
          total: matches.length,
          elements: matches.slice(0, 30).map(el => describeElement(el, { includeRect: true })),
        };
      }
      return buildTree(host.shadowRoot, Number(params.maxDepth ?? 5), Number(params.maxChildren ?? 40));
    }

    case 'state': {
      const conn = useConnectionStore.getState();
      const tools = useToolStore.getState();
      const ui = useUIStore.getState();

      return {
        url: window.location.href,
        title: document.title,
        readyState: document.readyState,
        connection: {
          status: conn.status,
          serverConfig: {
            ...conn.serverConfig,
            // No keys or header values here.
            relay: {
              url: conn.serverConfig.relay.url,
              hasApiKey: Boolean(conn.serverConfig.relay.apiKey),
              servers: conn.serverConfig.relay.servers.map(s => ({ ...s, headers: Object.keys(s.headers) })),
            },
          },
          relayErrors: conn.relayErrors,
          error: conn.error,
        },
        tools: {
          total: tools.availableTools.length,
          enabled: tools.availableTools.filter(t => tools.isToolEnabled(t.name)).length,
          names: tools.availableTools.map(t => t.name),
        },
        ui: {
          mcpEnabled: ui.mcpEnabled,
          messageQueuesEnabled: ui.messageQueuesEnabled,
          blockAbTestsEnabled: ui.blockAbTestsEnabled,
          blockWinterEffectsEnabled: ui.blockWinterEffectsEnabled,
          betterMessageButtonsEnabled: ui.betterMessageButtonsEnabled,
          retryInternalErrorsEnabled: ui.retryInternalErrorsEnabled,
          internalErrorRetrySec: ui.internalErrorRetrySec,
          abTestBlocker: await abTestBlockerService.refreshStatus(),
          quoteSelectionEnabled: ui.quoteSelectionEnabled,
          quoteButtonVisible: quoteSelectionService.isVisible(),
          typeAnywhereEnabled: ui.typeAnywhereEnabled,
          customSttEnabled: ui.customSttEnabled,
          customSttConfigured: Boolean(ui.customSttServerUrl.trim()),
          customSttStatus: customSttService.getStatus(),
        },
        injectedHosts: {
          runSettingsSection: Boolean(document.getElementById('aistudio-enhancer-run-settings')),
          settingsModalOpen: Boolean(document.querySelector('#aistudio-enhancer-modal-root .ase-modal-backdrop')),
          composerBarHost: Boolean(document.getElementById('mcp-composer-bar-host')),
          userComposer: Boolean(composerBridge.getUserTextarea()),
          functionBlocks: document.querySelectorAll('.function-block').length,
        },
        composer: {
          userDraft: composerBridge.getUserTextarea()?.value ?? '',
          nativeValue: composerBridge.getNativeTextarea()?.value ?? '',
          isModelGenerating: composerBridge.isModelGenerating(),
          isRunningTools: toolTurnOrchestrator.isRunningTools(),
          queuedMessages: composerBridge.getQueuedMessages(),
          attachments: await promptAttachmentsBridge.refreshState(),
        },
      };
    }

    case 'logs': {
      return { count: logs.length, entries: logs };
    }

    case 'health': {
      return { results: health.runAll(), report: health.buildReport() };
    }

    // Dev-only: force a System Instructions sync (opens Run settings/dialog if needed, then closes them).
    case 'sync-system-instructions': {
      const ok = await systemInstructionsService.syncIfNeeded(true);
      return { ok, runSettingsOpen: Boolean(getRunSettingsHost()) };
    }

    // Dev-only: patch persisted UI settings, e.g. {"toolCallTimeoutSec": 5}.
    case 'set-ui': {
      useUIStore.setState(params as Partial<ReturnType<typeof useUIStore.getState>>);
      const st = useUIStore.getState();
      return { toolCallTimeoutSec: st.toolCallTimeoutSec, mcpUnreachableTimeoutSec: st.mcpUnreachableTimeoutSec };
    }

    case 'mcp-reconnect': {
      const ok = await mcpClient.forceReconnect();
      return { ok, status: useConnectionStore.getState().status, tools: useToolStore.getState().availableTools.length };
    }

    // Dev-only: click the first element matching `selector` (optionally whose text includes `text`),
    // inside `shadowHost`'s shadow root when given.
    case 'click': {
      const selector = String(params.selector ?? '');
      const text = params.text !== undefined ? String(params.text) : null;
      const host = params.shadowHost ? document.querySelector(String(params.shadowHost)) : null;
      const root: ParentNode = host?.shadowRoot ?? document;
      const el = Array.from(root.querySelectorAll<HTMLElement>(selector)).find(
        e => text === null || (e.textContent || '').includes(text),
      );
      if (!el) throw new Error(`No element matches ${selector}${text !== null ? ` with text "${text}"` : ''}`);
      // Full pointer sequence: some handlers (e.g. the Quote button) act on mousedown.
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true }));
      el.click();
      return { clicked: el.tagName.toLowerCase(), text: (el.textContent || '').trim().slice(0, 80) };
    }

    // Dev-only: select text inside the first element matching `selector` (to exercise the Quote button).
    case 'select-text': {
      const el = document.querySelector(String(params.selector ?? ''));
      if (!el) throw new Error('No element to select in');
      // A real mouse selection moves focus out of the composer; mimic that.
      (document.activeElement as HTMLElement | null)?.blur();
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return { selected: sel?.toString().slice(0, 120) };
    }

    case 'last-net-response': {
      return networkResponseStore.getLastCaptured();
    }

    // Dev-only: drive the isolated user composer (same path as a real user typing + Cmd+Enter)
    case 'composer-draft': {
      const ta = composerBridge.getUserTextarea();
      if (!ta) throw new Error('Isolated user composer not mounted');
      ta.value = String(params.text ?? '');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return { userDraft: ta.value, nativeValue: composerBridge.getNativeTextarea()?.value ?? '' };
    }

    case 'composer-submit': {
      const ta = composerBridge.getUserTextarea();
      if (!ta) throw new Error('Isolated user composer not mounted');
      if (params.text !== undefined) {
        ta.value = String(params.text);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await composerBridge.handleUserSubmit();
      return {
        userDraftAfter: ta.value,
        isModelGenerating: composerBridge.isModelGenerating(),
        isRunningTools: toolTurnOrchestrator.isRunningTools(),
        queuedMessages: composerBridge.getQueuedMessages(),
      };
    }

    case 'scroll-run-settings': {
      const el = document.getElementById('aistudio-enhancer-run-settings');
      if (!el) throw new Error('Run settings section not mounted');
      el.scrollIntoView({ block: 'end' });
      const rect = el.getBoundingClientRect();
      return {
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
      };
    }

    case 'set-settings-modal': {
      if (params.open) {
        if (params.modal === 'stt') runSettingsUiService.openSttModal();
        else runSettingsUiService.openModal();
      } else {
        runSettingsUiService.closeModal();
      }
      return { open: Boolean(params.open), modal: params.open ? (params.modal === 'stt' ? 'stt' : 'mcp') : null };
    }

    case 'find-css': {
      const needle = String(params.needle || 'backdrop-filter').toLowerCase();
      const hits: string[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          for (const rule of Array.from(sheet.cssRules || [])) {
            const text = rule.cssText;
            if (text.toLowerCase().includes(needle)) {
              hits.push(text.slice(0, 300));
              if (hits.length >= 25) return hits;
            }
          }
        } catch {
          // cross-origin stylesheet
        }
      }
      return hits;
    }

    default:
      throw new Error(`Unknown debug action: ${action}`);
  }
}

const DEBUG_WS_URL = 'ws://127.0.0.1:7082?role=content';
const RECONNECT_DELAY_MS = 3000;

export function initDevDebugInspector(): void {
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    pushLog('error', args);
    origError(...args);
  };
  console.warn = (...args: unknown[]) => {
    pushLog('warn', args);
    origWarn(...args);
  };
  window.addEventListener('error', ev => pushLog('pageerror', [ev.error || ev.message]));
  window.addEventListener('unhandledrejection', ev => pushLog('pageerror', ['UnhandledRejection:', ev.reason]));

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
      let req: { id: string; action: string; params?: Record<string, unknown> };
      try {
        req = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      try {
        const result = await handleCommand(String(req.action), req.params);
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
      try {
        ws?.close();
      } catch {
        // ignore
      }
    });
  };

  connect();
}
