// Run: pnpm -F @extension/content-script test
//
// AI Studio's selectors, class names and attributes live in `dom.ts` only, so that a change on AI Studio's side is
// fixed in one file. This test fails when one of them is used anywhere else.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AISTUDIO } from './dom';

const SRC = path.join(import.meta.dirname, '..');
const PAGE_SCRIPTS = path.join(SRC, '../../../chrome-extension/public');

/** Names that only AI Studio and Angular use. */
const FOREIGN = [
  String.raw`(?<![\w-])(?:ms|mat|cdk)-[a-z][\w-]*`,
  String.raw`_ng(?:content|host)\b`,
  String.raw`(?<![\w-])data-(?:turn|test)-[\w-]+`,
];
/** In the catalogue, but also ours: the class of our cards, and the icon font our own buttons use. */
const SHARED = ['.function-block', '.material-symbols-outlined'];
/** Classes and attributes from the catalogue, e.g. `.turn-footer` and `formcontrolname`. */
const CATALOGUED = Object.values(AISTUDIO)
  .flatMap(({ sel }) => sel.match(/\.[a-z][\w-]+|(?<=\[)[a-z-]+(?=[\]^*=])/g) ?? [])
  .filter(name => !SHARED.includes(name) && !['role', 'name', 'type'].includes(name))
  .map(name => `${name.startsWith('.') ? '' : String.raw`(?<![\w-])`}${name.replace('.', String.raw`\.`)}(?![\\w-])`);

const FORBIDDEN = new RegExp([...FOREIGN, ...CATALOGUED].join('|'), 'g');

const withoutComments = (code: string): string =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

function sourceFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(?:tsx?|js)$/.test(file) && !/\.test\.|^(?:aistudio|dev)\//.test(file))
    .map(file => path.join(dir, file));
}

test('nothing but dom.ts knows the markup of AI Studio', () => {
  const files = [...sourceFiles(SRC), ...sourceFiles(PAGE_SCRIPTS)];
  assert.ok(files.length > 50, `only ${files.length} files found`);
  const leaks = files.flatMap(file => {
    const names = withoutComments(fs.readFileSync(file, 'utf8')).match(FORBIDDEN) ?? [];
    return names.map(name => `${path.relative(SRC, file)}: ${name}`);
  });
  assert.deepEqual(leaks, [], 'move these to aistudio/dom.ts');
});
