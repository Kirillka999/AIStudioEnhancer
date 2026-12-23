# AGENTS.md

Guide for AI coding agents working on **AIStudioEnhancer** — a Manifest V3 browser extension (Firefox & Chrome) that brings Model Context Protocol (MCP) tools and UX enhancements exclusively to **Google AI Studio** (`https://aistudio.google.com/`).

## Scope & Architecture

**AIStudioEnhancer** is tailored exclusively to **Google AI Studio** (all other AI site adapters, telemetry, Firebase Remote Config, legacy `browser-tools` / tab picker / page capture, manual `Run`/`Insert` buttons, and legacy `Auto Insert`/`Auto Submit`/`Auto Execute` toggles have been removed).

### Core Execution Flow
1. **Native Run Settings Section & Modals** (`components/runSettings/`): Instead of a floating sidebar or prompt-bar MCP button (both removed), `RunSettingsUiService` injects a native Google AI Studio-styled `AIStudioEnhancer` collapsible section at the bottom of `ms-prompt-run-settings` (after `Advanced settings`, separated by the native hairline divider). It provides:
   - `MCP` toggle + a status line (`McpStatus.tsx`: connected or not, Local/Relay, number of servers) + `Edit` modal (`McpSettingsModal`) for viewing connected MCP servers/endpoint, copying the command that starts the local proxy (`PROXY_COMMAND`, same as in `README.md`), switching between **Local server** and **MCP relay** (`RelayServers.tsx`: the user's own servers with URL, type and headers), refreshing/reconnecting, and toggling individual servers or tools on/off.
   - `Message queuing` toggle for enabling/disabling queued user messages while Gemini or MCP tools are running. While either is busy, an empty composer shows **Stop** (AI Studio's own during generation, ours while tools run); with text or an attachment it shows **Run**, which queues the message. Pressing Stop during generation also keeps the tool calls of that reply from running.
   - `Block A/B tests` toggle (`ab-test-blocker.js` + `ab-test-blocker.service.ts`) for preventing AI Studio from opting `GenerateContent` requests into random inline dual-model A/B preference tests (`<ms-inline-preference-vote>`) by hooking the Inline Preference Vote singleton's seen-chats `Set` before requests are built.
   - `Block winter effects` toggle (`winter-effects.service.ts`) for hiding AI Studio's seasonal prompt-box overlays (`ms-frozen-lake-overlay`, `ms-snow-overlay`) with one CSS rule.
   - `Better message buttons` toggle (`message-buttons.service.ts`): puts a Delete button before `ms-chat-turn-options` in the row under every message and hides Delete in the ⋮ menu. The second click within 3 s deletes: it opens that menu unseen and clicks AI Studio's own item.
   - `Retry internal errors` toggle (`retryInternalError` in `tool-turn-orchestrator.ts`): a reply that fails with an internal error is rerun (AI Studio's own Rerun button) `useUIStore.internalErrorRetrySec` seconds (default 2) after each error, without a limit, with a turn issue row above the composer meanwhile. The error is recognised by the code in the `GenerateContent` response (`isInternalError` in `network-response-store.ts`), never by its text; rate limits (8 / HTTP 429) and an overloaded model (14 / 503) are not retried.
   - `Quote selection` toggle (`quote-selection.service.ts`) for showing a floating native-styled `Quote` button when selecting text in any chat turn (user or model), attaching the quoted excerpt as a native AI Studio `text/plain` file via `promptAttachmentsBridge.attachTextFile` (`msFileCopyPaste`).
   - `Type anywhere` toggle (`type-anywhere.service.ts`): with no text field, menu or dialog active, a character key or Ctrl/Cmd+V focuses the user composer during `keydown`, so the browser itself types/pastes there. AI Studio's own `msFileCopyPaste` then handles the paste as usual (files and text over 25k characters become attachments).
   - `Custom STT` toggle + `Edit` modal (`CustomSttModal`) for configuring a custom real-time WebSocket STT server URL and API key.
   - `Settings` → `Edit` modal (`SettingsModal.tsx`): extension version in the title, **Tool call timeout** (`useUIStore.toolCallTimeoutSec`, default 30s), **Wait for an unreachable server** (`mcpUnreachableTimeoutSec`, default 60s, `0` = report the error at once), **Pause before a retry** (`internalErrorRetrySec`) and **Diagnostics** (`DiagnosticsRow.tsx`: probe summary + **Copy report**). In the main section a Diagnostics row appears only while a probe is failing (`<DiagnosticsRow onlyWhenFailing />`).
2. **Custom Real-Time Speech-to-Text** (`custom-stt.service.ts`): When `Custom STT` is enabled, capture-phase click interception replaces Google AI Studio's native `Speech to text` microphone button. It captures 16 kHz mono Int16 PCM audio (`AudioWorkletNode` with CSP-safe `ScriptProcessorNode` fallback), streams binary PCM chunks to `<serverUrl>/ws/transcribe?api_key=<apiKey>`, renders a compact live waveform + stop button, and inserts partial/committed transcript text directly into `composerBridge`. Submitting while recording automatically stops and drains the STT session first.
3. **System Instructions Sync** (`system-instructions.service.ts`): MCP tool instructions (`instruction-generator-compact.ts`) are synced directly into AI Studio's native **System Instructions** dialog (`ms-system-instructions textarea`), wrapped in `<!-- AISTUDIO-ENHANCER:START --> ... <!-- AISTUDIO-ENHANCER:END -->` so user-written system instructions are preserved. Instructions are never injected into chat.
4. **Isolated User Composer, Attachments & Queue** (`composer-bridge.ts` + `prompt-attachments-bridge.js` / `prompt-attachments-bridge.ts`): AI Studio's native `textarea[formcontrolname="promptText"]` is visually hidden (`mcp-native-transport-hidden`) and reserved strictly as a serialized transport channel. Users type into a dedicated `<textarea data-mcp-user-composer="true">`, so background `<function_result>` submissions never touch, overwrite, or move the user's draft text, draft attachments, or cursor. A `MAIN`-world `document_start` bridge (`chrome-extension/public/prompt-attachments-bridge.js`) hooks AI Studio's singleton prompt-attachments Angular signal via un-minified structural invariants (`totalTokenCount`, `mediaResolution`, `reset`) so **all** attachment types (local files/images/videos/audio, pasted large text `>25k`, Google Drive files, YouTube videos, sample media, recorded audio, camera photos, Figma selections, proto messages) move cleanly out of the prompt input into the queued message card in `#mcp-composer-bar-host` (native monochrome AI Studio styling with thumbnail/icon chips, Edit, and Cancel), restore back into AI Studio's native `<ms-prompt-media>` shelf on Edit, and stay isolated from `<function_result>` and queued flushes.
5. **Autonomous Parallel Turn Orchestrator** (`tool-turn-orchestrator.ts`): When Gemini finishes a non-thought model turn containing one or more JSONL tool calls, all calls in that turn execute **automatically in parallel** (`Promise.allSettled`) via `mcpClient.callTool`. Results (including formatted `ERROR: ...`) are combined in ascending `call_id` order into a **single** message (`<function_result call_id="N">`) and sent automatically via `composerBridge.sendSystemMessage`. Tool cards have no `Run`/`Insert`/`Attach` buttons — only read-only status badges (`.mcp-exec-status-badge`) and collapsible results.
   The loop is designed to run **unattended**; stalls surface as a "turn issue" row above the composer (`composerBridge.showTurnIssue`, with a manual retry + Dismiss) and retry by themselves (`showIssueWithAutoRetry`). While an issue is shown, queued user messages are held back so they never overtake the tool results.
   - **MCP server not connected / unreachable** (`useConnectionStore.status !== 'connected'`, or every call failed with an error for which `didNotReachServer` is true; an `MCP error …` never counts, because that request was sent): cards show `waiting`, the calls re-run automatically once the background reconnects (it re-checks every ~15s), and after `mcpUnreachableTimeoutSec` Gemini receives `ERROR: … (waited Ns). The tool did not run.` (`waitForMcpServer` / `failCallsAsUnreachable`).
   - **Results could not be sent** (Run button disabled, AI Studio still busy): 3 quick attempts, then a re-send every 20s until it succeeds, a new message is sent, or the chat changes.
   - **Tool timeout** (`toolCallTimeoutSec`) is passed from `core/mcp-client.ts` through the background (`mcp:call-tool` payload `timeoutMs`) into the SDK request options (`callTool` in `mcp-local.ts` / `mcp-relay.ts`). A timeout is an ordinary tool error for Gemini, **not** a connection loss.
   - **The DOM lags behind the response.** AI Studio types a reply out with a `setTimeout` animation that continues after generation ends (much slower in a background tab). Do not wait for the animation: `response-tap.js` reports the start and end of every request, every capture carries the request's `startedAt` (it belongs to a prompt only if `startedAt >= submittedAt`), the orchestrator completes a turn when that request ends, runs calls without a card from the capture (`merge-tool-calls.ts`), and `showPendingCardStatuses` puts statuses and results on the cards once they render. `waitForTurnRenderSettle` is only the fallback when the capture is missing or incomplete.
   - **The user can switch chats at any await.** Take `const isSameChat = chatNavigation.trackCurrentChat()` before the first `await` and check it before running tools, clicking Run or treating a message as accepted.
   - **MCP relay** (`chrome-extension/src/background/mcp-relay.ts`, `ServerConfig.mode === 'relay'`): the background calls `GET /v1/mcp/tools` (one request per server, so names never get the relay's own prefix) and `POST /v1/mcp/call`. Tools are named `<server>.<tool>`. An error may contain "Not connected to MCP server" **only** if the tool certainly did not run, because the orchestrator then runs it again. The relay key goes to the relay only. Never log or report `serverConfig.relay` (keys, headers).
   - **Never auto-retry a tool call.** Tool calls are not idempotent: `mcp:call-tool` is sent with `retries: 0` (`send` in `core/mcp-client.ts` otherwise retries failed requests 3×, which once made a failing tool run up to 4 times). Only the orchestrator re-runs calls, and only when they provably did not reach the server.
   - **A call with an unreadable parameter does not run** (`findUnreadableParameter`, e.g. an unescaped quote in the value): Gemini gets an error instead.
6. **Off-Screen Virtual Scroll Support** (`response-tap.js` + `network-response-store.ts`): AI Studio virtualizes off-screen `<ms-chat-turn>` elements by emptying `.turn-content` to `<!---->`. A passive read-only `MAIN`-world `document_start` script (`chrome-extension/public/response-tap.js`) observes `GenerateContent` XHR/fetch responses and posts them to `NetworkResponseStore`. If the latest model turn is off-screen when generation finishes, `ToolTurnOrchestrator` executes its tool calls in the background without scrolling, and shows the card badges/results (`showPendingCardStatuses`) once the user scrolls back down. If no network capture is available, it defers execution without dropping the turn and shows a `Jump to reply ↓` button.

### AI Studio Contract Layer (read this first when AI Studio changes)
Everything the extension assumes about AI Studio's frontend lives in two places:
- **DOM:** `pages/content/src/aistudio/dom.ts` — the `AISTUDIO` selector catalogue (each entry says which features depend on it) and every accessor services use (`getRunButton`, `isGenerating`, `getChatTurns`, `getTurnRole`, `isTurnContentMounted`, `getNativePromptTextarea`, `findOpenRunSettingsButton`, ...). Services must **not** call `querySelector` for AI Studio elements themselves. `aistudio/contract.test.ts` fails when an AI Studio selector, class or attribute appears anywhere else, the MAIN-world scripts included: those get the selectors they need from the content script with a request. (It cannot recognise plain tags such as `pre`.)
- **Angular internals (MAIN world):** `chrome-extension/public/angular-di-hooks.js` finds injectable services by structure (wraps provider factories at base-js bootstrap and via the `defineInjectable` helper for lazy modules). `prompt-attachments-bridge.js` and `ab-test-blocker.js` only register matchers (`matchClass` / `matchInstance`) with it.

Every assumption is a **probe** (`pages/content/src/aistudio/probes.ts`, registry in `health.ts`). Structural probes inspect the page; runtime probes are fed by services via `health.report(id, status, detail, evidence)`. Results show in Run settings → AIStudioEnhancer → **Diagnostics** (with **Copy report**) and via `node scripts/ff-debug.mjs health`.

Chat navigation (including the `new_chat` → `/prompts/<id>` Drive autosave that must NOT count as navigation) is decided once in `pages/content/src/aistudio/navigation.ts` (`chatNavigation.onChatChange` / `onAutosave`).

### Runbook: AI Studio shipped a change and something broke
1. Get the report: `node scripts/ff-debug.mjs health` (dev) or ask the user for Diagnostics → **Copy report**.
2. Each failing probe names the assumption, the affected features, the file/function to fix, and a DOM/payload excerpt.
3. Inspect the live page around it (`ff-debug.mjs html|tree|query ...`), then fix the selector/accessor in `aistudio/dom.ts` (or the matcher in the MAIN-world script). Keep selectors locale-independent (tag names, `formcontrolname`, `data-test-*`, Material icon names).
4. If the fix needs a new assumption, add a probe for it in `aistudio/probes.ts`.
5. Re-capture DOM fixtures from the live tab: `node scripts/capture-aistudio-fixtures.mjs idle` (chat with a user message, a model reply and a thought block) and `... generating` (while a reply streams). `pages/content/src/aistudio/dom.test.ts` checks every accessor against them.
6. `pnpm type-check`, `pnpm -F @extension/content-script test`, then re-run `ff-debug.mjs health` until it is clean.

### Key Paths
- `chrome-extension/manifest.ts` — MV3 manifest source (`*://*.aistudio.google.com/*`), including `angular-di-hooks.js` (must stay first), `response-tap.js`, `prompt-attachments-bridge.js`, and `ab-test-blocker.js` (`world: "MAIN"`, `run_at: "document_start"`). When `CLI_CEB_FIREFOX=true`, `packages/dev-utils/lib/manifest-parser/impl.ts` converts `background.service_worker` → `background.scripts`. There is no options page: all settings are in Run settings on the AI Studio page. Keep `permissions` minimal (`storage` only): copying works without `clipboardWrite` because it always starts from a click, and `tabs` is not needed for messaging.
- `chrome-extension/public/response-tap.js` — Passive read-only `GenerateContent` response observer (cross-browser Firefox & Chrome MV3).
- `chrome-extension/public/angular-di-hooks.js` — Shared `MAIN`-world lookup of Angular injectable services by structure (`window.__aseAngularHooks.register/status`).
- `chrome-extension/public/prompt-attachments-bridge.js` — `MAIN`-world `document_start` bridge to AI Studio's prompt attachments Angular signal (universal detach/restore/discard stash across all attachment types).
- `chrome-extension/public/ab-test-blocker.js` — `MAIN`-world `document_start` blocker that hooks AI Studio's Inline Preference Vote singleton via structural invariants so `GenerateContent` omits the A/B opt-in flag when `Block A/B tests` is enabled.
- `chrome-extension/public/` — Extension logo icons (`icon-16.png`, `icon-34.png`, `icon-48.png`, `icon-128.png`).
- `chrome-extension/src/background/index.ts` — Background script managing MCP proxy connections (`sse`, `streamable-http`, `websocket`) and messaging with content scripts. All connecting goes through `connectToServer({ force })`, for the local server and the relay alike (`connectSource`, `isSourceHealthy`, `getSourceTools`); nothing may use the server settings before `serverConfigLoaded`.
- `chrome-extension/src/background/dev-debug-bridge.ts` — Dev-only WebSocket client (`ws://127.0.0.1:7082?role=background`).
- `pages/content/src/index.ts` — Content script entry: starts the card renderer once, then `initializeAllServices()` (`services/index.ts`). There is no event bus: shared state lives in the zustand stores (`stores/`).
- `chrome-extension/src/background/mcp-local.ts` — Client for the local MCP server over SSE, Streamable HTTP or WebSocket (transports of the MCP SDK). It has the same methods as `RelayClient` in `mcp-relay.ts`.
- `pages/content/src/core/mcp-client.ts` — The page's side: sends requests to the background and applies its broadcasts to the stores. All message types are in `pages/content/src/types/messages.ts`.
- `pages/content/src/components/runSettings/` — Native AI Studio Run Settings section (`RunSettingsSection.tsx`), Material-style MCP servers & tools modal (`McpSettingsModal.tsx`), Custom STT settings modal (`CustomSttModal.tsx`), general Settings modal (`SettingsModal.tsx`), diagnostics row (`DiagnosticsRow.tsx`), slide toggle (`SlideSwitch.tsx`), styles (`styles.ts`), and DOM injector (`RunSettingsInjector.ts`).
- `pages/content/src/services/composer-bridge.ts` — Isolated user composer, native transport mutex, Run/Stop interception, native-styled queue bar with attachment chips, and draft isolation.
- `pages/content/src/services/prompt-attachments-bridge.ts` — Content-script RPC client and cached state for `prompt-attachments-bridge.js`.
- `pages/content/src/services/ab-test-blocker.service.ts` — Content-script controller syncing `useUIStore.blockAbTestsEnabled` to `ab-test-blocker.js`.
- `pages/content/src/services/quote-selection.service.ts` — Floating `Quote` button on chat text selection that attaches quoted excerpts as native `text/plain` prompt attachments via `promptAttachmentsBridge`.
- `pages/content/src/services/custom-stt.service.ts` — Custom real-time WebSocket STT service (native mic button interception, 16 kHz PCM capture, live waveform UI, composer streaming).
- `pages/content/src/services/tool-turn-orchestrator.ts` — Turn-based parallel MCP tool orchestrator and deferred off-screen card reconciliation.
- `pages/content/src/services/system-instructions.service.ts` — Native AI Studio System Instructions synchronization (`instruction-generator-compact.ts`).
- `pages/content/src/services/network-response-store.ts` — MakerSuite `GenerateContent` parser (skips thought parts) and JSONL call extractor.
- `pages/content/src/aistudio/` — AI Studio contract layer: `dom.ts` (selectors + accessors), `navigation.ts` (chat-switch tracker), `health.ts` + `probes.ts` (self-diagnostics).
- `pages/content/src/utils/aistudio-url.ts` — URL helpers used by `aistudio/navigation.ts` to recognise in-place Drive autosave transitions (`/prompts/new_chat` → `/prompts/<id>`).
- `pages/content/src/render_prescript/` — Flicker-free JSONL tool-call parser, read-only status cards, and grouped multi-result pills (`renderer/functionBlock.ts`, `renderer/functionResult.ts`, `renderer/components.ts`, `renderer/styles.ts`).
- `pages/content/src/dev/debug-inspector.ts` — Dev-only DOM, Shadow DOM, Zustand/composer state, network tap, and console log inspector (`ws://127.0.0.1:7082?role=content`).
- `packages/` — Workspace packages (`shared`: the logger; `hmr`, `env`, `dev-utils`, `vite-config`, `tsconfig`, `zipper`: build tooling).
- `scripts/dev-debug-server.mjs` & `scripts/ff-debug.mjs` — Local dev debug bridge server and CLI.
- `.github/workflows/build.yml` — Manual-only (`workflow_dispatch`) CI workflow that runs `type-check`, builds Chrome (`AIStudioEnhancer-chrome.zip`) + Firefox (`AIStudioEnhancer-firefox.xpi`, auto-signed via AMO `--channel unlisted` when `AMO_JWT_ISSUER`/`AMO_JWT_SECRET` secrets are set), uploads Actions artifacts, and publishes a GitHub Release (never runs on push/PR). **Releasing:** `pnpm update-version <x.y.z>` (must be higher than the latest release), commit, push, run the workflow. The release also gets `updates.json` (`scripts/make-firefox-updates.mjs`), which `gecko.update_url` in the manifest points to: this is how installed Firefox copies update themselves.

---

## Environment & Build Commands

- **Requirements:** Node.js `>=22.13.0`, `pnpm@9.15.1` (`corepack enable`).
- If `pnpm` is not directly in `PATH`, use `corepack pnpm` (or add a temporary wrapper for `turbo`, which invokes `pnpm` by name).

### Common Commands
```bash
# Install dependencies
pnpm install

# Build the workspace packages (required before the first type-check)
pnpm turbo ready

# Type-check all packages
pnpm type-check

# Production build (Chrome)
pnpm build

# Production build (Firefox — converts manifest to background.scripts)
pnpm build:firefox

# Distribution archives (dist-zip/*.zip for Chrome, dist-zip/*.xpi for Firefox)
pnpm zip
pnpm zip:firefox

# Lint
pnpm lint
```

### Offline / Sandbox Build Note
`packages/hmr` defines `clean:bundle` using `pnpm dlx rimraf build`, which attempts a registry lookup. If running without network access, skip `clean:bundle` and build directly:
```bash
# Firefox production build without network
bash bash-scripts/set_global_env.sh CLI_CEB_FIREFOX=true && rm -rf dist && ./node_modules/.bin/turbo build

# Chrome production build without network
bash bash-scripts/set_global_env.sh && rm -rf dist && ./node_modules/.bin/turbo build
```

> **Firefox manifest requirement:** Always set `CLI_CEB_FIREFOX=true` when building or developing for Firefox. Without it, `dist/manifest.json` contains `background.service_worker`, which Firefox rejects on load.

---

## Live Debugging Workflow (Firefox)

### Do NOT Use WebDriver / `--remote-debugging-port`
Google AI Studio detects WebDriver mode (`navigator.webdriver === true`) and blocks model generation with a permission error. Do **not** launch Firefox with `--remote-debugging-port` / WebDriver BiDi or attempt to spoof/bypass detection.

### Recommended Dev Loop (Normal Firefox + HMR + Dev Debug Bridge)
Run two local background daemons while developing:

1. **Firefox watch + HMR server** (`ws://localhost:7081`):
   ```bash
   bash bash-scripts/set_global_env.sh CLI_CEB_DEV=true CLI_CEB_FIREFOX=true
   ./node_modules/.bin/turbo ready
   ./node_modules/.bin/turbo watch dev --concurrency 20
   ```
2. **Local dev debug bridge server** (`127.0.0.1:7082`):
   ```bash
   node scripts/dev-debug-server.mjs
   # or: pnpm dev:debug
   ```
3. **In normal Firefox (once):**
   - Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `dist/manifest.json`.
   - Open `https://aistudio.google.com/`.

From then on, edits in `pages/content/` rebuild in ~1–2 seconds and automatically refresh the AI Studio tab via HMR (`packages/hmr`).

### Inspecting the Live AI Studio Page
Use `scripts/ff-debug.mjs` to inspect the live page, DOM, Shadow DOM, extension stores, composer state, network captures, and console errors:

```bash
# Check connection status (background + content sockets)
node scripts/ff-debug.mjs status

# List open Google AI Studio tabs
node scripts/ff-debug.mjs tabs

# Run all AI Studio compatibility probes and print the Markdown diagnostics report
node scripts/ff-debug.mjs health

# Dump extension, composer, and orchestrator state
node scripts/ff-debug.mjs state

# Query any CSS selector (returns tag, classes, attrs, text, visibility, rect)
node scripts/ff-debug.mjs query "textarea, .prompt-box-container, .buttons-row" 20

# Print a compact DOM outline for any subtree
node scripts/ff-debug.mjs tree "main" 5 40

# Read raw outerHTML of an element
node scripts/ff-debug.mjs html ".prompt-box-container" 20000

# Inspect inside an open Shadow DOM (e.g. sidebar or composer status/queue bar)
node scripts/ff-debug.mjs shadow "#mcp-composer-bar-host" "button"

# Read captured console.warn, console.error, and uncaught page errors
node scripts/ff-debug.mjs logs

# Inspect the last captured GenerateContent network response (dev-only)
node scripts/ff-debug.mjs raw '{"action":"last-net-response"}'

# Dev-only drivers for live end-to-end tests
node scripts/ff-debug.mjs raw '{"action":"mcp-reconnect"}'
node scripts/ff-debug.mjs raw '{"action":"click","params":{"selector":"button","text":"tune"}}'
node scripts/ff-debug.mjs raw '{"action":"click","params":{"shadowHost":"#mcp-composer-bar-host","selector":"button","text":"Run tools"}}'
node scripts/ff-debug.mjs raw '{"action":"select-text","params":{"selector":"[data-turn-role=\"Model\"] ms-text-chunk"}}'
node scripts/ff-debug.mjs raw '{"action":"sync-system-instructions"}'
node scripts/ff-debug.mjs raw '{"action":"html","params":{"selector":"ms-chat-turn","index":-1}}'

# Change persisted UI settings for a test (dev-only), e.g. a short tool timeout
node scripts/ff-debug.mjs raw '{"action":"set-ui","params":{"toolCallTimeoutSec":5}}'

# Drive the isolated user composer for end-to-end tests (dev-only)
node scripts/ff-debug.mjs raw '{"action":"composer-draft","params":{"text":"draft text"}}'
node scripts/ff-debug.mjs raw '{"action":"composer-submit","params":{"text":"hello"}}'

# Send arbitrary structured params (e.g. computed styles or outerHTML per match)
node scripts/ff-debug.mjs raw '{"action":"query","params":{"selector":".mcp-aistudio-button-base","includeStyles":["color","background-color"],"includeHtml":true}}'
```

---

## Gotchas & Conventions

1. **Gating dev-only code in Vite:**
   Because this project uses `vite build --mode development` (not `vite serve`), **`import.meta.env.DEV` is always `false`** at build time. Gate dev-only code with `if (import.meta.env.MODE === 'development')` (in app code) or `IS_DEV` from `@extension/env` (in Vite configs) so it runs in dev builds and is tree-shaken from production builds.
2. **IIFE content script bundle:**
   `pages/content` bundles as IIFE (`dist/content/index.iife.js` / `index.iife_dev.js`). Avoid dynamic `import()` code-splitting inside `pages/content/src`.
3. **Watch rebuilds of `chrome-extension/`:**
   Edits in `chrome-extension/manifest.ts`, `chrome-extension/public/` and `chrome-extension/src/background/` rebuild in 2–4 seconds, and the extension then reloads itself (`chrome.runtime.reload()`). Refresh the AI Studio tab afterwards: its content script still belongs to the old copy. Keep `ignoreTransformCache` in `chrome-extension/vite.config.mts`: without it every rebuild after the first one fails in Vite's commonjs plugin.
4. **Firefox `chrome.*` vs `browser.*`:**
   In Firefox MV3, prefer `browser.*` or callback-wrapped `chrome.*` for messaging APIs like `tabs.sendMessage`; awaiting `chrome.tabs.sendMessage(...)` without a callback can resolve to `undefined`.
5. **AI Studio virtual scroll & thinking turns:**
   - Off-screen `<ms-chat-turn>` elements have an empty `<div class="turn-content"><!----></div>`. Never assume `calls.length === 0` if `.turn-content` is unmounted.
   - Thinking models (e.g., `gemini-4-hydrogen`) render thoughts in a separate `<ms-chat-turn class="thought-activity-host">` and tag thought tuples in `GenerateContent` JSON with a truthy flag (`1`/`true`) at tuple index `>= 2`. Always skip both so thought text never triggers tool calls.
6. **AI Studio locale-independent selectors:**
   UI labels (like `Stop` or `Close panel` / `Cerrar panel`) are localized. Find buttons by Material icon ligature (`findButtonByIcon` in `aistudio/dom.ts`) or structural attributes; aria-label text may only be a fallback. Generation state comes from `getRunButtonState()` (`progress_activity` icon vs `.run-button-label`).
7. **Composer focus & cursor isolation:**
   Angular click handlers on `.prompt-box-container` call `nativeTextarea.focus()` if click/mouse/input events bubble up. Keep event propagation stopped on `textarea[data-mcp-user-composer="true"]` (except file/image `paste`), redirect `focusin` from the hidden native textarea back to the user textarea, and **never** call `setSelectionRange` with a pre-await cursor snapshot after async delays.
8. **Logo / icons:**
   The extension logo (`icon-16.png`, `icon-34.png`, `icon-48.png`, `icon-128.png`) is a full-color gradient mark on a transparent background — render as-is without `dark:invert`.
9. **AI Studio `new_chat` Drive autosave URL transitions:**
   A few seconds into a brand-new chat, Google AI Studio autosaves it to Drive and rewrites the URL from `/prompts/new_chat` to `/prompts/<id>` in-place without unmounting the existing `<ms-chat-turn>` DOM nodes. Never treat raw `window.location.href` changes blindly as navigation to a different chat (which would cancel/snapshot in-flight MCP tool turns or wipe queued messages); subscribe to `chatNavigation` in `pages/content/src/aistudio/navigation.ts` instead.
10. **Verification:**
   Always run `turbo type-check` and `pnpm -F @extension/content-script test` after edits. When changing AI Studio selectors, composer logic, or UI, also verify live DOM/state via `node scripts/ff-debug.mjs` (start with `health`) against the user's open AI Studio tab.
