<h1>
  <img src="chrome-extension/public/icon-128.png" alt="AIStudioEnhancer logo" width="32" height="32" align="top" />
  AIStudioEnhancer
</h1>

A Manifest V3 browser extension for Chrome and Firefox that brings Model Context Protocol (MCP) tool execution and workflow improvements natively into [Google AI Studio](https://aistudio.google.com/).

<p>
  <a href="https://github.com/Kirillka999/AIStudioEnhancer/releases/latest/download/AIStudioEnhancer-chrome.zip">
    <img src="https://img.shields.io/badge/Chrome-Download_.zip-2b3137?style=for-the-badge&logo=googlechrome&logoColor=4285F4&labelColor=1f2328" alt="Download for Chrome (.zip)" />
  </a>
  <a href="https://github.com/Kirillka999/AIStudioEnhancer/releases/latest/download/AIStudioEnhancer-firefox.xpi">
    <img src="https://img.shields.io/badge/Firefox-Download_.xpi-2b3137?style=for-the-badge&logo=firefoxbrowser&logoColor=FF7139&labelColor=1f2328" alt="Download for Firefox (.xpi)" />
  </a>
</p>

> The MCP client and proxy engine in this project is based on [**MCP-SuperAssistant**](https://github.com/srbhptl39/MCP-SuperAssistant) by Saurabh Patel. Full credit goes to the original author for building the underlying MCP architecture and proxy.

---

## Features

All controls live in a native-styled **AIStudioEnhancer** section at the bottom of Google AI Studio's **Run settings** panel — no floating sidebars or extra toolbars.

| Toggle | Description |
| --- | --- |
| **MCP** | Connects to local or remote MCP servers, syncs tool definitions into System Instructions, and runs tool calls autonomously in parallel. Includes an **Edit** modal to manage servers and toggle individual tools. |
| **Message queuing** | Lets you compose and queue follow-up prompts (with attachments) while Gemini is generating or executing MCP tools. |
| **Block A/B tests** | Prevents AI Studio from opting `GenerateContent` requests into random dual-model inline preference tests before requests are sent. |
| **Quote selection** | Shows a floating **Quote** button when selecting text in any user or model turn, attaching the excerpt as a native AI Studio `text/plain` file. |
| **Custom STT** | Replaces AI Studio's microphone button with a custom real-time WebSocket speech-to-text backend. Includes an **Edit** modal for server URL and API key. |

### MCP Tools & Autonomous Execution
- **Native System Instructions sync** — Tool schemas are written into AI Studio's System Instructions dialog inside `<!-- AISTUDIO-ENHANCER:START --> ... <!-- AISTUDIO-ENHANCER:END -->` markers, leaving your own instructions untouched.
- **Parallel turn execution** — When Gemini emits one or more tool calls in a turn, all calls run concurrently and their results are returned automatically in a single `<function_result>` message.
- **Off-screen virtual scroll support** — Passively observes `GenerateContent` responses so tool calls still execute in the background when the latest turn is scrolled out of view, then reconciles status badges and collapsible outputs once you scroll back.
- **Transports** — Supports `SSE`, `Streamable HTTP`, and `WebSocket` MCP proxy endpoints.

### Isolated Composer & Message Queuing
- Keeps your active draft and cursor isolated from background `<function_result>` submissions.
- Queued messages render in a native monochrome bar above the prompt box with **Edit** and **Cancel** actions.
- Supports all AI Studio attachment types in the queue (local files, images, audio/video, pasted large text, Google Drive files, YouTube links, samples, and recordings) and restores them back to the prompt shelf on edit.

### Quote Selection
- Select any text inside a user message or model response to surface a compact **Quote** button positioned near the selection.
- Attaches the quoted text as a native `text/plain` prompt attachment (`Quote: "..."`) with `[Quoted from User/Model]:` context, live token count, click-to-preview, **Inline media**, and full compatibility with **Message queuing**.

### Block A/B Tests
- Hooks AI Studio's inline preference vote state before `GenerateContent` payloads are constructed so requests are not opted into dual-model A/B comparisons.

### Custom Real-Time STT
- Captures 16 kHz mono 16-bit PCM audio (`AudioWorkletNode` with `ScriptProcessorNode` fallback) and streams binary chunks to `<serverUrl>/ws/transcribe?api_key=<apiKey>`.
- Displays a compact live waveform and stop button, streaming partial and committed transcripts directly into the composer. Submitting while recording stops and drains the final transcript automatically.

---

## Running the MCP Proxy

Start the local MCP proxy with your `config.json` before enabling MCP tools:

```bash
npx -y @srbhptl39/mcp-superassistant-proxy@latest --config ./config.json --outputTransport sse
```

<details>
<summary>Example <code>config.json</code></summary>

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/workspace"]
    }
  }
}
```

</details>

By default, the proxy listens on `http://localhost:3006/sse`. You can change the server URL and transport in the extension's **Options** page or via **Run settings → AIStudioEnhancer → MCP → Edit**.

---

## Installation

### From Releases

Download the latest archive using the buttons at the top of this page (or from [Releases](https://github.com/Kirillka999/AIStudioEnhancer/releases/latest)):

- **Chrome** — Unzip `AIStudioEnhancer-chrome.zip`, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
- **Firefox** — Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `AIStudioEnhancer-firefox.xpi` (or install permanently in Firefox Developer Edition / Nightly / ESR with `xpinstall.signatures.required` set to `false`).

### Building from Source

**Requirements:** Node.js `>= 22.12.0` and `pnpm@9.15.1` (`corepack enable`).

```bash
git clone https://github.com/Kirillka999/AIStudioEnhancer.git
cd AIStudioEnhancer
pnpm install
```

```bash
# Chrome
pnpm build        # outputs unpacked extension to dist/
pnpm zip          # outputs archive to dist-zip/

# Firefox
pnpm build:firefox   # outputs unpacked Firefox MV3 extension to dist/
pnpm zip:firefox     # outputs .xpi archive to dist-zip/
```

---

## License

[MIT](./LICENSE)
