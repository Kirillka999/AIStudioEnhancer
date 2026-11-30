# AGENTS.md

Guide for AI coding agents working on **AI Studio MCP** — a Manifest V3 browser extension (Firefox & Chrome) that brings Model Context Protocol (MCP) tools exclusively to **Google AI Studio** (`https://aistudio.google.com/`).

## Scope & Architecture

This repo is a streamlined fork of MCP SuperAssistant stripped down to **Google AI Studio only** (all other AI site adapters, telemetry, Firebase Remote Config, and built-in `browser-tools` / tab picker / page capture have been removed).

### Key Paths
- `chrome-extension/manifest.ts` — MV3 manifest source (`*://*.aistudio.google.com/*`). When `CLI_CEB_FIREFOX=true`, `packages/dev-utils/lib/manifest-parser/impl.ts` automatically converts `background.service_worker` → `background.scripts` and `options_page` → `options_ui`.
- `chrome-extension/src/background/index.ts` — Background script managing MCP proxy connections (`sse`, `streamable-http`, `websocket`) and messaging with content scripts / options.
- `chrome-extension/src/background/dev-debug-bridge.ts` — Dev-only WebSocket client (`ws://127.0.0.1:7082?role=background`).
- `chrome-extension/src/mcpclient/` — MCP client & transport plugins (`SSEPlugin`, `StreamableHttpPlugin`, `WebSocketPlugin`).
- `chrome-extension/public/` — Official MCP logo master (`mcp_logo.png`, 640×640) and scaled icons (`icon-16.png`, `icon-34.png`, `icon-48.png`, `icon-128.png`).
- `pages/content/src/plugins/adapters/aistudio.adapter.ts` — Google AI Studio adapter (DOM selectors, composer text insertion, submit, file attachment, MCP button injection, input-chip anchors).
- `pages/content/src/plugins/plugin-registry.ts` — Registers `SidebarPlugin` and `AIStudioAdapter`.
- `pages/content/src/components/sidebar/` — Shadow DOM sidebar UI, tool list, instruction generators (`instructionGeneratorCompact.ts`, `instructionGeneratorJson.ts`, `instructionGenerator.ts`).
- `pages/content/src/components/mcpPopover/` — MCP toolbar button and settings popover injected into AI Studio's `.buttons-row`.
- `pages/content/src/render_prescript/` — Flicker-free JSONL tool-call parser and card renderer (`core/config.ts` holds AI Studio selectors).
- `pages/content/src/services/input-chips.ts` — Compact input chips rendered above the prompt textarea.
- `pages/content/src/dev/debug-inspector.ts` — Dev-only DOM, Shadow DOM, Zustand state, and console log inspector (`ws://127.0.0.1:7082?role=content`).
- `pages/options/src/Options.tsx` — Settings page (MCP server URL & transport).
- `packages/` — Workspace packages (`shared`, `storage`, `ui`, `hmr`, `env`, `dev-utils`, `vite-config`, `i18n`, `zipper`, etc.).
- `scripts/dev-debug-server.mjs` & `scripts/ff-debug.mjs` — Local dev debug bridge server and CLI.

---

## Environment & Build Commands

- **Requirements:** Node.js `>=22.12.0`, `pnpm@9.15.1` (`corepack enable`).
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

# Distribution zips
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
Use `scripts/ff-debug.mjs` to inspect the live page, DOM, Shadow DOM, extension stores, and console errors at any time:

```bash
# Check connection status (background + content sockets)
node scripts/ff-debug.mjs status

# List open Google AI Studio tabs
node scripts/ff-debug.mjs tabs

# Dump extension state (adapter status, Zustand stores, injected hosts)
node scripts/ff-debug.mjs state

# Query any CSS selector (returns tag, classes, attrs, text, visibility, rect)
node scripts/ff-debug.mjs query "textarea, .prompt-box-container, .buttons-row" 20

# Print a compact DOM outline for any subtree
node scripts/ff-debug.mjs tree "main" 5 40

# Read raw outerHTML of an element
node scripts/ff-debug.mjs html ".prompt-box-container" 20000

# Inspect inside an open Shadow DOM (e.g. sidebar or input chips)
node scripts/ff-debug.mjs shadow "#mcp-sidebar-host"
node scripts/ff-debug.mjs shadow "#mcp-sidebar-host" "button"

# Read captured console.warn, console.error, and uncaught page errors
node scripts/ff-debug.mjs logs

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
   `chrome-extension/vite.config.mts` uses `vite-plugin-node-polyfills`, which can fail during incremental watch rebuilds with `[commonjs] Cannot read properties of undefined (reading 'resolved')`. After editing `chrome-extension/manifest.ts` or `chrome-extension/src/background/`, restart the watch process (or run a fresh build), then ask the user to click **Reload** in `about:debugging` and refresh the AI Studio tab.
4. **Firefox `chrome.*` vs `browser.*`:**
   In Firefox MV3, prefer `browser.*` (from `webextension-polyfill`) or callback-wrapped `chrome.*` for messaging APIs like `tabs.sendMessage`; awaiting `chrome.tabs.sendMessage(...)` without a callback can resolve to `undefined`.
5. **Logo / icons in dark mode:**
   The official MCP icon (`chrome-extension/public/mcp_logo.png` and scaled `icon-*.png`) is black on a transparent background. Always render it with `dark:invert` (Tailwind UI in `Sidebar.tsx` / `Options.tsx`) or CSS `mask-image` + `backgroundColor: currentColor` (`mcpPopover.tsx`) so it stays legible across light/dark themes and button states.
6. **Verification:**
   Always run `turbo type-check` after edits. When changing AI Studio selectors or UI, also verify live DOM/state via `node scripts/ff-debug.mjs` against the user's open AI Studio tab.
