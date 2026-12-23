import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(readFileSync('./package.json', 'utf8'));

const manifest = {
  manifest_version: 3,
  name: 'AIStudioEnhancer',
  browser_specific_settings: {
    gecko: {
      id: 'aistudio-enhancer@kirillka999.github.io',
      strict_min_version: '140.0',
      // Firefox checks this file about once a day; .github/workflows/build.yml publishes it with every release.
      update_url: 'https://github.com/Kirillka999/AIStudioEnhancer/releases/latest/download/updates.json',
    },
  },
  version: packageJson.version,
  description: 'MCP tools and enhancements for Google AI Studio',
  host_permissions: ['*://*.aistudio.google.com/*'],

  permissions: ['storage'],
  background: {
    service_worker: 'background.js',
    type: 'module',
  },
  icons: {
    128: 'icon-128.png',
    48: 'icon-48.png',
    34: 'icon-34.png',
    16: 'icon-16.png',
  },
  content_scripts: [
    {
      matches: ['*://*.aistudio.google.com/*'],
      // angular-di-hooks.js must come first: the two scripts after it register matchers with it.
      js: ['angular-di-hooks.js', 'response-tap.js', 'prompt-attachments-bridge.js', 'ab-test-blocker.js'],
      run_at: 'document_start',
      world: 'MAIN',
    },
    {
      matches: ['*://*.aistudio.google.com/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
  ],
  web_accessible_resources: [
    {
      resources: [
        '*.js',
        'content/*.js',
        'icon-128.png',
        'icon-48.png',
        'icon-34.png',
        'icon-16.png',
      ],
      matches: ['*://*.aistudio.google.com/*'],
    },
  ],
} satisfies chrome.runtime.ManifestV3;

export default manifest;
