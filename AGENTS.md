# AGENTS.md

Guide for AI coding agents working on **AIStudioEnhancer** — a Manifest V3 browser extension (Firefox & Chrome) that brings Model Context Protocol (MCP) tools and UX enhancements exclusively to **Google AI Studio** (`https://aistudio.google.com/`).

## Scope & Architecture

**AIStudioEnhancer** is tailored exclusively to **Google AI Studio** (all other AI site adapters, telemetry, Firebase Remote Config, legacy `browser-tools` / tab picker / page capture, manual `Run`/`Insert` buttons, and legacy `Auto Insert`/`Auto Submit`/`Auto Execute` toggles have been removed).

### Core Execution Flow
1. **Native Run Settings Section & Modals** (`components/runSettings/`): Instead of a floating sidebar or prompt-bar MCP button (both removed), `RunSettingsUiService` injects a native Google AI Studio-styled `AIStudioEnhancer` collapsible section at the bottom of `ms-prompt-run-settings` (after `Advanced settings`, separated by the native hairline divider). It provides:
   - `MCP` toggle + `Edit` modal (`McpSettingsModal`) for viewing connected MCP servers/endpoint, refreshing/reconnecting, and toggling individual servers or tools on/off.
   - `Message queuing` toggle for enabling/disabling queued user messages while Gemini or MCP tools are running.
   - `Block A/B tests` toggle (`ab-test-blocker.js` + `ab-test-blocker.service.ts`) for preventing AI Studio from opting `GenerateContent` requests into random inline dual-model A/B preference tests (`<ms-inline-preference-vote>`) by hooking the Inline Preference Vote singleton's seen-chats `Set` before requests are built.
   - `Quote selection` toggle (`quote-selection.service.ts`) for showing a floating native-styled `Quote` button when selecting text in any chat turn (user or model), attaching the quoted excerpt as a native AI Studio `text/plain` file via `promptAttachmentsBridge.attachTextFile` (`msFileCopyPaste`).
   - `Custom STT` toggle + `Edit` modal (`CustomSttModal`) for configuring a custom real-time WebSocket STT server URL and API key.
2. **Custom Real-Time Speech-to-Text** (`custom-stt.service.ts`): When `Custom STT` is enabled, capture-phase click interception replaces Google AI Studio's native `Speech to text` microphone button. It captures 16 kHz mono Int16 PCM audio (`AudioWorkletNode` with CSP-safe `ScriptProcessorNode` fallback), streams binary PCM chunks to `<serverUrl>/ws/transcribe?api_key=<apiKey>`, renders a compact live waveform + stop button, and inserts partial/committed transcript text directly into `composerBridge`. Submitting while recording automatically stops and drains the STT session first.
3. **System Instructions Sync** (`system-instructions.service.ts`): MCP tool instructions (`instruction-generator-compact.ts` / `instruction-generator-json.ts`) are synced directly into AI Studio's native **System Instructions** dialog (`ms-system-instructions textarea`), wrapped in `<!-- AISTUDIO-ENHANCER:START --> ... <!-- AISTUDIO-ENHANCER:END -->` so user-written system instructions are preserved. Instructions are never injected into chat.
4. **Isolated User Composer, Attachments & Queue** (`composer-bridge.ts` + `prompt-attachments-bridge.js` / `prompt-attachments-bridge.ts`): AI Studio's native `textarea[formcontrolname="promptText"]` is visually hidden (`mcp-native-transport-hidden`) and reserved strictly as a serialized transport channel. Users type into a dedicated `<textarea data-mcp-user-composer="true">`, so background `<function_result>` submissions never touch, overwrite, or move the user's draft text, draft attachments, or cursor. A `MAIN`-world `document_start` bridge (`chrome-extension/public/prompt-attachments-bridge.js`) hooks AI Studio's singleton prompt-attachments Angular signal via un-minified structural invariants (`promptText`, `totalTokenCount`, `mediaResolution`, `reset`) so **all** attachment types (local files/images/videos/audio, pasted large text `>25k`, Google Drive files, YouTube videos, sample media, recorded audio, camera photos, Figma selections, proto messages) move cleanly out of the prompt input into the queued message card in `#mcp-composer-bar-host` (native monochrome AI Studio styling with thumbnail/icon chips, Edit, and Cancel), restore back into AI Studio's native `<ms-prompt-media>` shelf on Edit, and stay isolated from `<function_result>` and queued flushes.
5. **Autonomous Parallel Turn Orchestrator** (`tool-turn-orchestrator.ts`): When Gemini finishes a non-thought model turn containing one or more JSONL tool calls, all calls in that turn execute **automatically in parallel** (`Promise.allSettled`) via `mcpClient.callTool`. Results (including formatted `ERROR: ...`) are combined in ascending `call_id` order into a **single** message (`<function_result call_id="N">`) and sent automatically via `composerBridge.sendSystemMessage`. Tool cards have no `Run`/`Insert`/`Attach` buttons — only read-only status badges (`.mcp-exec-status-badge`) and collapsible results.
6. **Off-Screen Virtual Scroll Support** (`response-tap.js` + `network-response-store.ts`): AI Studio virtualizes off-screen `<ms-chat-turn>` elements by emptying `.turn-content` to `<!---->`. A passive read-only `MAIN`-world `document_start` script (`chrome-extension/public/response-tap.js`) observes `GenerateContent` XHR/fetch responses and posts them to `NetworkResponseStore`. If the latest model turn is off-screen when generation finishes, `ToolTurnOrchestrator` executes its tool calls in the background without scrolling, and reconciles the card badges/results (`reconcileDeferredCardResults`) once the user scrolls back down. If no network capture is available, it defers execution without dropping the turn and shows a `Jump to reply ↓` button.

### Key Paths
- `chrome-extension/manifest.ts` — MV3 manifest source (`*://*.aistudio.google.com/*`), including `response-tap.js`, `prompt-attachments-bridge.js`, and `ab-test-blocker.js` (`world: "MAIN"`, `run_at: "document_start"`). When `CLI_CEB_FIREFOX=true`, `packages/dev-utils/lib/manifest-parser/impl.ts` converts `background.service_worker` → `background.scripts` and `options_page` → `options_ui`.
- `chrome-extension/public/response-tap.js` — Passive read-only `GenerateContent` response observer (cross-browser Firefox & Chrome MV3).
- `chrome-extension/public/prompt-attachments-bridge.js` — `MAIN`-world `document_start` bridge to AI Studio's prompt attachments Angular signal (universal detach/restore/discard stash across all attachment types).
- `chrome-extension/public/ab-test-blocker.js` — `MAIN`-world `document_start` blocker that hooks AI Studio's Inline Preference Vote singleton via structural invariants so `GenerateContent` omits the A/B opt-in flag when `Block A/B tests` is enabled.
- `chrome-extension/public/` — Extension logo icons (`icon-16.png`, `icon-34.png`, `icon-48.png`, `icon-128.png`).
- `chrome-extension/src/background/index.ts` — Background script managing MCP proxy connections (`sse`, `streamable-http`, `websocket`) and messaging with content scripts / options.
- `chrome-extension/src/background/dev-debug-bridge.ts` — Dev-only WebSocket client (`ws://127.0.0.1:7082?role=background`).
- `chrome-extension/src/mcpclient/` — MCP client & transport plugins (`SSEPlugin`, `StreamableHttpPlugin`, `WebSocketPlugin`).
- `pages/content/src/components/runSettings/` — Native AI Studio Run Settings section (`RunSettingsSection.tsx`), Material-style MCP servers & tools modal (`McpSettingsModal.tsx`), Custom STT settings modal (`CustomSttModal.tsx`), slide toggle (`SlideSwitch.tsx`), styles (`styles.ts`), and DOM injector (`RunSettingsInjector.ts`).
- `pages/content/src/services/composer-bridge.ts` — Isolated user composer, native transport mutex, Run/Stop interception, native-styled queue bar with attachment chips, and draft isolation.
- `pages/content/src/services/prompt-attachments-bridge.ts` — Content-script RPC client and cached state for `prompt-attachments-bridge.js`.
- `pages/content/src/services/ab-test-blocker.service.ts` — Content-script controller syncing `useUIStore.blockAbTestsEnabled` to `ab-test-blocker.js`.
- `pages/content/src/services/quote-selection.service.ts` — Floating `Quote` button on chat text selection that attaches quoted excerpts as native `text/plain` prompt attachments via `promptAttachmentsBridge`.
- `pages/content/src/services/custom-stt.service.ts` — Custom real-time WebSocket STT service (native mic button interception, 16 kHz PCM capture, live waveform UI, composer streaming).
- `pages/content/src/services/tool-turn-orchestrator.ts` — Turn-based parallel MCP tool orchestrator and deferred off-screen card reconciliation.
- `pages/content/src/services/system-instructions.service.ts` — Native AI Studio System Instructions synchronization (`instruction-generator-compact.ts`, `instruction-generator-json.ts`).
- `pages/content/src/services/network-response-store.ts` — MakerSuite `GenerateContent` parser (skips thought parts) and JSONL call extractor.
- `pages/content/src/utils/aistudio-url.ts` — Helpers distinguishing in-place Drive autosave transitions (`/prompts/new_chat` → `/prompts/<id>`) from real chat navigations.
- `pages/content/src/plugins/adapters/aistudio.adapter.ts` — Google AI Studio adapter (text insertion, form submission, file attachment, URL tracking).
- `pages/content/src/plugins/plugin-registry.ts` — Registers `AIStudioAdapter`.
- `pages/content/src/render_prescript/` — Flicker-free JSONL tool-call parser, read-only status cards, and grouped multi-result pills (`renderer/functionBlock.ts`, `renderer/functionResult.ts`, `renderer/components.ts`, `renderer/styles.ts`).
- `pages/content/src/dev/debug-inspector.ts` — Dev-only DOM, Shadow DOM, Zustand/composer state, network tap, and console log inspector (`ws://127.0.0.1:7082?role=content`).
- `pages/options/src/Options.tsx` — Settings page (MCP server URL & transport).
- `packages/` — Workspace packages (`shared`, `storage`, `ui`, `hmr`, `env`, `dev-utils`, `vite-config`, `i18n`, `zipper`, etc.).
- `scripts/dev-debug-server.mjs` & `scripts/ff-debug.mjs` — Local dev debug bridge server and CLI.
- `.github/workflows/build.yml` — Manual-only (`workflow_dispatch`) CI workflow that runs `type-check`, builds Chrome (`AIStudioEnhancer-chrome.zip`) + Firefox (`AIStudioEnhancer-firefox.xpi`, auto-signed via AMO `--channel unlisted` when `AMO_JWT_ISSUER`/`AMO_JWT_SECRET` secrets are set), uploads Actions artifacts, and publishes/updates a GitHub Release (never runs on push/PR).

---

## Environment & Build Commands

- **Requirements:** Node.js `>=22.13.0`, `pnpm@9.15.1` (`corepack enable`).
- If `pnpm` is not directly in `PATH`, use `corepack pnpm` (or add a temporary wrapper for `turbo`, which invokes `pnpm` by name).

### Common Commands
```bash
# Install dependencies
pnpm install

# Prepare workspace packages (required before first type-check so @extension/i18n generates lib/i18n.js)
pnpm turbo ready

# Type-check all packages
pnpm type-check

# Production build (Chrome)
pnpm build

# Production build (Firefox — converts manifest to background.scripts + options_ui)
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

From then on, edits in `pages/content/` or `pages/options/` rebuild in ~1–2 seconds and automatically refresh the AI Studio tab via HMR (`packages/hmr`).

### Inspecting the Live AI Studio Page
Use `scripts/ff-debug.mjs` to inspect the live page, DOM, Shadow DOM, extension stores, composer state, network captures, and console errors:

```bash
# Check connection status (background + content sockets)
node scripts/ff-debug.mjs status

# List open Google AI Studio tabs
node scripts/ff-debug.mjs tabs

# Dump extension, adapter, composer, and orchestrator state
node scripts/ff-debug.mjs state

# Query any CSS selector (returns tag, classes, attrs, text, visibility, rect)
node scripts/ff-debug.mjs query "textarea, .prompt-box-container, .buttons-row" 20

# Print a compact DOM outline for any subtree
node scripts/ff-debug.mjs tree "main" 5 40

# Read raw outerHTML of an element
node scripts/ff-debug.mjs html ".prompt-box-container" 20000

# Inspect inside an open Shadow DOM (e.g. sidebar or composer status/queue bar)
node scripts/ff-debug.mjs shadow "#mcp-sidebar-host"
node scripts/ff-debug.mjs shadow "#mcp-composer-bar-host"

# Read captured console.warn, console.error, and uncaught page errors
node scripts/ff-debug.mjs logs

# Inspect the last captured GenerateContent network response (dev-only)
node scripts/ff-debug.mjs raw '{"action":"last-net-response"}'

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
3. **Incremental watch rebuilds of `chrome-extension/`:**
   `chrome-extension/vite.config.mts` uses `vite-plugin-node-polyfills`, which can fail during incremental watch rebuilds with `[commonjs] Cannot read properties of undefined (reading 'resolved')`. After editing `chrome-extension/manifest.ts`, `chrome-extension/public/`, or `chrome-extension/src/background/`, restart the watch process (or run a fresh build), then ask the user to click **Reload** in `about:debugging` and refresh the AI Studio tab.
4. **Firefox `chrome.*` vs `browser.*`:**
   In Firefox MV3, prefer `browser.*` (from `webextension-polyfill`) or callback-wrapped `chrome.*` for messaging APIs like `tabs.sendMessage`; awaiting `chrome.tabs.sendMessage(...)` without a callback can resolve to `undefined`.
5. **AI Studio virtual scroll & thinking turns:**
   - Off-screen `<ms-chat-turn>` elements have an empty `<div class="turn-content"><!----></div>`. Never assume `calls.length === 0` if `.turn-content` is unmounted.
   - Thinking models (e.g., `gemini-4-hydrogen`) render thoughts in a separate `<ms-chat-turn class="thought-activity-host">` and tag thought tuples in `GenerateContent` JSON with a truthy flag (`1`/`true`) at tuple index `>= 2`. Always skip both so thought text never triggers tool calls.
6. **AI Studio locale-independent selectors:**
   UI labels (like `Stop` or `Close panel` / `Cerrar panel`) are localized. Detect model generation via `ms-run-button` containing Material symbol `progress_activity` or lacking `.run-button-label`, and close dialogs via `mat-dialog-container button[data-test-close-button], mat-dialog-container button[mat-dialog-close]`.
7. **Composer focus & cursor isolation:**
   Angular click handlers on `.prompt-box-container` call `nativeTextarea.focus()` if click/mouse/input events bubble up. Keep event propagation stopped on `textarea[data-mcp-user-composer="true"]` (except file/image `paste`), redirect `focusin` from the hidden native textarea back to the user textarea, and **never** call `setSelectionRange` with a pre-await cursor snapshot after async delays.
8. **Logo / icons:**
   The extension logo (`icon-16.png`, `icon-34.png`, `icon-48.png`, `icon-128.png`) is a full-color gradient mark on a transparent background — render as-is without `dark:invert`.
9. **AI Studio `new_chat` Drive autosave URL transitions:**
   A few seconds into a brand-new chat, Google AI Studio autosaves it to Drive and rewrites the URL from `/prompts/new_chat` to `/prompts/<id>` in-place without unmounting the existing `<ms-chat-turn>` DOM nodes. Never treat raw `window.location.href` changes blindly as navigation to a different chat (which would cancel/snapshot in-flight MCP tool turns or wipe queued messages); use `pages/content/src/utils/aistudio-url.ts` plus an anchor `<ms-chat-turn>` connectedness check.
10. **Verification:**
   Always run `turbo type-check` after edits. When changing AI Studio selectors, composer logic, or UI, also verify live DOM/state via `node scripts/ff-debug.mjs` against the user's open AI Studio tab.
