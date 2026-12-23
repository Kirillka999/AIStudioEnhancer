<h1>
  <img src="chrome-extension/public/icon-128.png" alt="AIStudioEnhancer logo" width="32" height="32" align="top" />
  AIStudioEnhancer
</h1>

A Manifest V3 browser extension for Chrome and Firefox that brings MCP and power-user features into [Google AI Studio](https://aistudio.google.com/)

[![Download for Chrome (.zip)](https://img.shields.io/badge/Chrome-Download_.zip-2b3137?style=for-the-badge&logo=googlechrome&logoColor=4285F4&labelColor=1f2328)](https://github.com/Kirillka999/AIStudioEnhancer/releases/latest/download/AIStudioEnhancer-chrome.zip) [![Add to Firefox](https://img.shields.io/badge/Firefox-Add_Extension-2b3137?style=for-the-badge&logo=firefoxbrowser&logoColor=FF7139&labelColor=1f2328)](https://github.com/Kirillka999/AIStudioEnhancer/releases/latest/download/AIStudioEnhancer-firefox.xpi)

> The MCP engine is based on [**MCP-SuperAssistant**](https://github.com/srbhptl39/MCP-SuperAssistant) by Saurabh Patel – big thanks to him for building it

![AIStudioEnhancer in Google AI Studio](assets/showcase.png)

---

## Features

All controls live in a native-styled **AIStudioEnhancer** section at the bottom of Google AI Studio's **Run settings** panel — no floating sidebars or extra toolbars.

| Toggle | Description |
| --- | --- |
| **MCP** | Connects to local or remote MCP servers, syncs tool definitions into System Instructions, and runs tool calls autonomously in parallel. |
| **Message queuing** | Lets you compose and queue follow-up prompts (with attachments) while Gemini is generating or executing MCP tools. |
| **Block A/B tests** | Prevents AI Studio from opting `GenerateContent` requests into random dual-model inline preference tests before requests are sent. |
| **Block winter effects** | Hides the seasonal ice and snow animations AI Studio draws over the prompt box. |
| **Better message buttons** | Moves **Delete** from the ⋮ menu of a message into the row of buttons under it. Click it twice to delete the message. |
| **Retry internal errors** | When a reply fails with "An internal error has occurred", reruns it until it succeeds. The pause before each retry is set in **Settings** (2 s by default). Other errors, such as rate limits, are left alone. |
| **Quote selection** | Shows a floating **Quote** button when selecting text in any user or model turn, attaching the excerpt as a text file. |
| **Type anywhere** | With no text field focused, typing or pasting goes straight to the prompt. Pasted files are attached as if dropped. |
| **Custom STT** | Replaces AI Studio's microphone button with a custom real-time WebSocket speech-to-text backend. |

---

## Running the MCP Proxy

Start the local MCP proxy with your `config.json` before enabling MCP tools (the command can also be copied from **Run settings → AIStudioEnhancer → MCP → Edit**):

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

By default, the proxy listens on `http://localhost:3006/sse`. You can change the server URL and transport in **Run settings → AIStudioEnhancer → MCP → Edit**.

### Remote servers through an MCP relay

Instead of a local proxy you can use remote MCP servers through a [GeminiMCPRelay](https://github.com/Kirillka999/GeminiMCPRelay) instance with the `POST /v1/mcp/call` endpoint. In **MCP → Edit** choose **MCP relay**, enter the relay's address (and an API key if it needs one), then add your servers: name, URL, type (HTTP or SSE) and optional headers. The relay sees these headers and every tool call, so use one you trust.

---

## Installation

### From Releases

In Firefox the extension updates itself: Firefox looks for a new release about once a day. Versions up to 1.1.0 cannot do this yet, so install a newer one by hand once. In Chrome updates are manual.

Download the latest archive using the buttons at the top of this page (or from [Releases](https://github.com/Kirillka999/AIStudioEnhancer/releases/latest)):

- **Chrome** — Unzip `AIStudioEnhancer-chrome.zip`, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
- **Firefox** — Click **Add Extension** above in Firefox (or open the downloaded `AIStudioEnhancer-firefox.xpi` file in Firefox) and confirm the installation prompt.

### Building from Source

**Requirements:** Node.js `>= 22.13.0` and `pnpm@9.15.1` (`corepack enable`).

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
