/**
 * Probe catalogue: one entry per assumption the extension makes about AI Studio.
 *
 * Structural probes inspect the page when the diagnostics are run. Runtime probes (no `check`) show the
 * last outcome a service reported with `health.report(id, ...)`.
 *
 * Adding a feature that relies on something new in AI Studio? Add its selector to `./dom.ts` and a
 * probe here, so the next AI Studio change shows up in Diagnostics instead of as a silent failure.
 */
import { health, htmlSnippet, type ProbeOutcome } from './health';
import {
  AISTUDIO,
  findSpeechToTextButton,
  getChatTurns,
  getLatestNonThoughtTurn,
  getNativePromptTextarea,
  getPromptBoxContainer,
  getRunButton,
  getRunButtonHost,
  getRunButtonState,
  getRunSettingsHost,
  getThemeClass,
  getTurnOptions,
  getTurnRole,
  getWinterOverlays,
  isOnChatPage,
  isThoughtTurn,
  isTurnContentMounted,
  type RunButtonState,
} from './dom';
import { promptAttachmentsBridge } from '../services/prompt-attachments-bridge';
import { abTestBlockerService } from '../services/ab-test-blocker.service';
import { useUIStore } from '../stores/ui.store';

const NOT_CHAT_PAGE: ProbeOutcome = { status: 'n/a', detail: 'Not on a chat page' };
const DOM_FILE = 'pages/content/src/aistudio/dom.ts';

/** How long the Run button may show neither its idle label nor the generating icon before we flag it. */
const RUN_BUTTON_UNKNOWN_GRACE_MS = 5000;
/** A generation this long is almost certainly a stuck "generating" detection, not a real response. */
const GENERATING_SUSPICIOUS_MS = 15 * 60 * 1000;
const SAMPLE_MS = 1000;

/** Our card and the text it replaces. */
const TOOL_CALL = ['.function-block:not(.function-result-container)', /"type"\s*:\s*"function_call_start"/] as const;
const TOOL_RESULT = ['.function-result-container', /<function_result\b/] as const;

// Run button state is sampled continuously so the probe can tell a transient re-render from a real break.
let lastRunState: RunButtonState = 'missing';
let runStateSince = Date.now();
let sampler: ReturnType<typeof setInterval> | null = null;

function sampleRunButton(): void {
  const state = getRunButtonState();
  if (state !== lastRunState) {
    lastRunState = state;
    runStateSince = Date.now();
  }
}

export function registerProbes(): void {
  health.register({
    id: 'theme-class',
    title: 'Light / dark theme',
    assumption: 'AI Studio keeps `dark-theme` or `light-theme` as a class on <body>.',
    usedBy: 'Colors of tool cards, the message queue bar and the Quote button (fallback: the system theme).',
    fixIn: `${DOM_FILE}: getThemeClass()`,
    check: () =>
      getThemeClass()
        ? { status: 'ok' }
        : { status: 'warn', detail: `Neither class is on <body> (class="${document.body.className}")` },
  });

  health.register({
    id: 'run-button',
    title: 'Run button',
    assumption: `AI Studio's send button matches \`${AISTUDIO.runButton.sel}\`.`,
    usedBy: 'Sending every message and tool result; detecting when Gemini is generating; the Stop override.',
    fixIn: `${DOM_FILE}: AISTUDIO.runButtonHost / runButton`,
    check: () => {
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      if (getRunButton()) return { status: 'ok' };
      return {
        status: 'fail',
        detail: `No element matches \`${AISTUDIO.runButton.sel}\``,
        evidence: htmlSnippet(getPromptBoxContainer()),
      };
    },
  });

  health.register({
    id: 'run-button-state',
    title: 'Generation detection',
    assumption:
      `While idle the Run button contains \`${AISTUDIO.runButtonIdleLabel.sel}\`; while generating it shows the ` +
      `Material icon \`${AISTUDIO.generatingIcon.sel}\`.`,
    usedBy:
      'Knowing when a Gemini reply is finished (auto-running tools), the message queue, and every send ' +
      '(sends wait until generation ends). If this breaks the tool loop stalls silently.',
    fixIn: `${DOM_FILE}: getRunButtonState() and AISTUDIO.runButtonIdleLabel / generatingIcon`,
    check: () => {
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      sampleRunButton();
      const forMs = Date.now() - runStateSince;
      const evidence = htmlSnippet(getRunButtonHost());
      if (lastRunState === 'missing') return { status: 'n/a', detail: 'Run button not found (see run-button)' };
      if (lastRunState === 'unknown' && forMs > RUN_BUTTON_UNKNOWN_GRACE_MS) {
        return {
          status: 'fail',
          detail: `Run button has shown neither its idle label nor the generating icon for ${Math.round(forMs / 1000)}s; the extension treats this as "still generating"`,
          evidence,
        };
      }
      if (lastRunState === 'generating' && forMs > GENERATING_SUSPICIOUS_MS) {
        return {
          status: 'warn',
          detail: `"Generating" for ${Math.round(forMs / 60000)} min; if Gemini is actually idle, the generating marker changed`,
          evidence,
        };
      }
      return { status: 'ok', detail: `Currently ${lastRunState}` };
    },
  });

  health.register({
    id: 'native-prompt-textarea',
    title: 'Prompt textarea (transport)',
    assumption: `AI Studio's prompt input matches \`${AISTUDIO.nativePromptTextarea.sel}\` and sits inside \`${AISTUDIO.promptBoxContainer.sel}\`.`,
    usedBy: 'Sending every message (it is the hidden transport) and mounting the extension composer.',
    fixIn: `${DOM_FILE}: AISTUDIO.nativePromptTextarea / promptBoxContainer`,
    check: () => {
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      const ta = getNativePromptTextarea('[data-mcp-user-composer]');
      if (!ta) {
        return {
          status: 'fail',
          detail: `No element matches \`${AISTUDIO.nativePromptTextarea.sel}\``,
          evidence: htmlSnippet(document.querySelector(AISTUDIO.promptBox.sel)),
        };
      }
      if (!getPromptBoxContainer(ta)) {
        return {
          status: 'fail',
          detail: `The prompt textarea is not inside \`${AISTUDIO.promptBoxContainer.sel}\``,
          evidence: htmlSnippet(ta.parentElement?.parentElement),
        };
      }
      return { status: 'ok' };
    },
  });

  health.register({
    id: 'user-composer',
    title: 'Extension composer',
    assumption: 'The extension can mount its own textarea next to the hidden native one.',
    usedBy: 'Typing messages (the native textarea is hidden), message queuing, draft isolation.',
    fixIn: 'pages/content/src/services/composer-bridge.ts: mountIfPossible()',
    check: () => {
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      if (document.querySelector('textarea[data-mcp-user-composer="true"]')) return { status: 'ok' };
      return {
        status: 'fail',
        detail: 'The extension composer is not mounted, so the prompt box may be unusable',
        evidence: htmlSnippet(getPromptBoxContainer()),
      };
    },
  });

  health.register({
    id: 'chat-turn-structure',
    title: 'Chat turns',
    assumption:
      `Each message is a \`${AISTUDIO.chatTurn.sel}\` with an \`id\`, a role marker (\`${AISTUDIO.userTurnRole.sel}\` / ` +
      `\`${AISTUDIO.modelTurnRole.sel}\`) and a \`${AISTUDIO.turnContent.sel}\` element.`,
    usedBy: 'Detecting tool calls in Gemini replies, never running calls quoted in user messages, the Quote button.',
    fixIn: `${DOM_FILE}: AISTUDIO.chatTurn / userTurnRole / modelTurnRole / turnContent, getTurnRole()`,
    check: () => {
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      if (getChatTurns().length === 0) return { status: 'n/a', detail: 'No messages in this chat yet' };
      const turn = getLatestNonThoughtTurn();
      if (!turn) return { status: 'n/a', detail: 'Only thought turns present' };
      const problems: string[] = [];
      if (!getTurnRole(turn)) problems.push('no role marker');
      if (!turn.querySelector(AISTUDIO.turnContent.sel)) problems.push(`no \`${AISTUDIO.turnContent.sel}\``);
      if (problems.length > 0) {
        return { status: 'fail', detail: `Latest turn: ${problems.join(', ')}`, evidence: htmlSnippet(turn, 3000) };
      }
      if (!turn.id) {
        return {
          status: 'warn',
          detail: 'Latest turn has no `id`; duplicate tool-run protection falls back to weaker keys',
          evidence: htmlSnippet(turn, 1500),
        };
      }
      return { status: 'ok' };
    },
  });

  health.register({
    id: 'tool-cards',
    title: 'Tool cards',
    assumption:
      `The text of a code block is in a \`${AISTUDIO.codeBlockText.sel}\`, the text of a user message in ` +
      `\`${AISTUDIO.userTextChunk.sel}\`.`,
    usedBy: 'Showing tool calls and their results as cards instead of text. The tools run without the cards too.',
    fixIn: `${DOM_FILE}: AISTUDIO.codeBlockText / userTextChunk, getCodeBlockText()`,
    check: () => {
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      let cards = 0;
      for (const turn of getChatTurns()) {
        const role = getTurnRole(turn);
        if (!role || isThoughtTurn(turn)) continue;
        const [card, text] = role === 'Model' ? TOOL_CALL : TOOL_RESULT;
        if (turn.querySelector(card)) cards++;
        else if (text.test(turn.textContent ?? '')) {
          return {
            status: 'warn',
            detail: `A tool ${role === 'Model' ? 'call (possibly written outside a code block)' : 'result'} is shown as text, not as a card`,
            evidence: htmlSnippet(turn, 3000),
          };
        }
      }
      return cards > 0 ? { status: 'ok' } : { status: 'n/a', detail: 'No tool calls or results on screen' };
    },
  });

  health.register({
    id: 'run-settings-section',
    title: 'Settings section',
    assumption: `The Run settings panel renders \`${AISTUDIO.runSettings.sel}\`, where the extension mounts its section.`,
    usedBy: 'The AIStudioEnhancer settings (MCP, queuing, toggles, these diagnostics).',
    fixIn: `${DOM_FILE}: AISTUDIO.runSettings / runSettingsInPanel; components/runSettings/RunSettingsInjector.ts`,
    check: () => {
      const host = getRunSettingsHost();
      if (!host) return { status: 'n/a', detail: 'Run settings panel is closed' };
      return document.getElementById('aistudio-enhancer-run-settings')
        ? { status: 'ok' }
        : {
            status: 'fail',
            detail: 'Run settings is open but the section is not mounted',
            evidence: htmlSnippet(host, 2000),
          };
    },
  });

  health.register({
    id: 'attachments-bridge',
    title: 'Attachments hook',
    assumption:
      "`prompt-attachments-bridge.js` finds AI Studio's prompt service by its un-minified members " +
      '(`totalTokenCount`, `mediaResolution`, `reset`) and its attachments signal.',
    usedBy: 'Keeping draft attachments out of tool results, attachments in queued messages, the Quote button.',
    fixIn:
      'chrome-extension/public/prompt-attachments-bridge.js: installServiceHook() matchers, isPromptAttachmentsService(), resolveAttachmentsSignal(); shared lookup in chrome-extension/public/angular-di-hooks.js',
    check: () => {
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      if (promptAttachmentsBridge.getCachedState().ready) return { status: 'ok' };
      // The service is created lazily by AI Studio; only flag it once the prompt box exists.
      if (!getNativePromptTextarea()) return { status: 'n/a', detail: 'Prompt box not mounted yet' };
      void abTestBlockerService.refreshStatus();
      return {
        status: 'fail',
        detail: 'The prompt attachments service was not found in the page (MAIN-world hook did not match)',
        evidence: `angular-di-hooks status: ${JSON.stringify(abTestBlockerService.getLastStatus().angularHooks ?? null)}`,
      };
    },
  });

  health.register({
    id: 'ab-test-blocker',
    title: 'A/B test blocker hook',
    assumption:
      '`ab-test-blocker.js` finds the inline preference-vote service by `"NEITHER"`, two arms with ' +
      '`.citations`/`.eventId` signals, and its seen-chats `Set`.',
    usedBy: 'Block A/B tests toggle.',
    fixIn:
      'chrome-extension/public/ab-test-blocker.js: isInlinePreferenceServiceClass(), findSeenPromptsSet(); shared lookup in chrome-extension/public/angular-di-hooks.js',
    check: () => {
      if (!useUIStore.getState().blockAbTestsEnabled) return { status: 'n/a', detail: 'Toggle is off' };
      void abTestBlockerService.refreshStatus();
      const status = abTestBlockerService.getLastStatus();
      if (status.hooked) return { status: 'ok', detail: `Blocked ${status.interceptedCalls} A/B opt-in(s)` };
      // The service lives in a lazily loaded module, so it may legitimately not exist before the first message.
      return {
        status: getChatTurns().length > 0 ? 'warn' : 'n/a',
        detail: 'Inline preference-vote service not hooked (expected after the first message is sent)',
        evidence: `angular-di-hooks status: ${JSON.stringify(status.angularHooks ?? null)}`,
      };
    },
  });

  health.register({
    id: 'winter-overlays',
    title: 'Winter overlays',
    assumption: `The ice and snow on the prompt box are drawn inside \`${AISTUDIO.winterOverlays.sel}\`.`,
    usedBy: 'Block winter effects toggle.',
    fixIn: `${DOM_FILE}: AISTUDIO.winterOverlays`,
    check: () => {
      if (!useUIStore.getState().blockWinterEffectsEnabled) return { status: 'n/a', detail: 'Toggle is off' };
      const overlays = getWinterOverlays();
      if (overlays.length === 0) return { status: 'n/a', detail: 'AI Studio shows no winter overlay now' };
      return overlays.every(el => getComputedStyle(el).display === 'none')
        ? { status: 'ok', detail: `Hiding ${overlays.length} overlay(s)` }
        : { status: 'fail', detail: 'An overlay is still displayed' };
    },
  });

  health.register({
    id: 'message-buttons',
    title: 'Message buttons',
    assumption:
      `The row of buttons under a message contains \`${AISTUDIO.turnOptions.sel}\`, whose menu has an item with the ` +
      `Material icon \`${AISTUDIO.deleteIcon.sel}\`.`,
    usedBy: 'Better message buttons toggle.',
    fixIn: `${DOM_FILE}: AISTUDIO.turnOptions / deleteMenuItem / deleteIcon, findDeleteMenuItem()`,
    check: () => {
      if (!useUIStore.getState().betterMessageButtonsEnabled) return { status: 'n/a', detail: 'Toggle is off' };
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      const turn = getChatTurns().findLast(isTurnContentMounted);
      if (!turn) return { status: 'n/a', detail: 'No messages on screen' };
      return getTurnOptions().length > 0
        ? { status: 'ok' }
        : { status: 'warn', detail: 'No message on screen has a ⋮ button', evidence: htmlSnippet(turn, 3000) };
    },
  });

  health.register({
    id: 'speech-to-text-button',
    title: 'Speech-to-text button',
    assumption: `AI Studio's mic button is found by jslog \`${AISTUDIO.speechToTextJslog.sel}\` or a \`mic\` icon with a canvas.`,
    usedBy: 'Custom STT (replacing the native microphone).',
    fixIn: `${DOM_FILE}: isSpeechToTextButton()`,
    check: () => {
      if (!useUIStore.getState().customSttEnabled) return { status: 'n/a', detail: 'Custom STT is off' };
      if (!isOnChatPage()) return NOT_CHAT_PAGE;
      return findSpeechToTextButton()
        ? { status: 'ok' }
        : { status: 'fail', detail: 'Native mic button not found', evidence: htmlSnippet(getPromptBoxContainer()) };
    },
  });

  // ---- Runtime probes: fed by services via health.report() ----

  health.register({
    id: 'system-instructions-sync',
    title: 'System Instructions sync',
    assumption:
      `Run settings opens via a \`tune\` button; the card \`${AISTUDIO.systemInstructionsCard.sel}\` opens a dialog ` +
      `with \`${AISTUDIO.systemInstructionsTextarea.sel}\`.`,
    usedBy: 'Telling Gemini which MCP tools exist and how to call them.',
    fixIn: `${DOM_FILE}: findOpenRunSettingsButton(), getSystemInstructionsCard(), getSystemInstructionsTextarea(); services/system-instructions.service.ts`,
  });

  health.register({
    id: 'response-tap',
    title: 'Network response capture',
    assumption:
      '`response-tap.js` sees `GenerateContent` responses (XHR/fetch) and `network-response-store.ts` can pull ' +
      'the visible model text out of them.',
    usedBy: 'Running tool calls of replies that are scrolled off-screen (virtualized).',
    fixIn:
      'chrome-extension/public/response-tap.js (URL match), pages/content/src/services/network-response-store.ts: extractVisibleModelText()',
  });

  health.register({
    id: 'internal-error-retry',
    title: 'Retry of internal errors',
    assumption: `A failed reply, or the user message above it, has a Rerun button matching \`${AISTUDIO.rerunButton.sel}\`.`,
    usedBy: 'Retry internal errors toggle.',
    fixIn: `${DOM_FILE}: AISTUDIO.rerunButton, findRerunButton(), revealRerunButton(); isInternalError() in services/network-response-store.ts`,
  });

  health.register({
    id: 'mcp-connection',
    title: 'MCP server availability',
    assumption: 'The MCP server is reachable when Gemini asks for tools.',
    usedBy: 'Running tools. Calls made while it is down wait and re-run automatically once it reconnects.',
    fixIn: 'Not an AI Studio issue: check the MCP server / proxy (Run settings → MCP → Edit).',
  });

  health.register({
    id: 'tool-results-delivery',
    title: 'Tool results delivery',
    assumption: 'Tool results can be sent through the hidden prompt textarea and the Run button.',
    usedBy: 'The automatic tool loop.',
    fixIn: 'pages/content/src/services/composer-bridge.ts: sendViaNativeTransport()',
  });
}

export function startProbeSampling(): void {
  if (sampler) return;
  sampleRunButton();
  sampler = setInterval(sampleRunButton, SAMPLE_MS);
}
