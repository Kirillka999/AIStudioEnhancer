// Writes the file Firefox reads to find new versions (`gecko.update_url` in the manifest).
// Usage: node scripts/make-firefox-updates.mjs <signed.xpi> <release tag> <output.json>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [xpiPath, tag, outPath] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
const { gecko } = manifest.browser_specific_settings;
const repoUrl = gecko.update_url.replace(/\/releases\/.*$/, '');

const updates = {
  addons: {
    [gecko.id]: {
      updates: [
        {
          version: manifest.version,
          update_link: `${repoUrl}/releases/download/${encodeURIComponent(tag)}/${path.basename(xpiPath)}`,
          update_hash: `sha256:${createHash('sha256').update(readFileSync(xpiPath)).digest('hex')}`,
          applications: { gecko: { strict_min_version: gecko.strict_min_version } },
        },
      ],
    },
  },
};
writeFileSync(outPath, `${JSON.stringify(updates, null, 2)}\n`);
console.log(JSON.stringify(updates, null, 2));
