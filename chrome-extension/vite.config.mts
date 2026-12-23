import { resolve } from 'node:path';
import { defineConfig, type PluginOption } from 'vite';
import makeManifestPlugin from './utils/plugins/make-manifest-plugin.js';
import { watchPublicPlugin, watchRebuildPlugin } from '@extension/hmr';
import { watchOption } from '@extension/vite-config';
import { IS_DEV, IS_PROD } from '@extension/env';

const rootDir = resolve(import.meta.dirname);
const srcDir = resolve(rootDir, 'src');

const outDir = resolve(rootDir, '..', 'dist');

/**
 * Without this every rebuild in watch mode fails: "[commonjs] Cannot read properties of undefined (reading 'resolved')".
 * Vite's commonjs plugin loses the metadata of a cached module (ajv, from the MCP SDK), so transform all modules again.
 * Rollup ignores `cache: false` in watch mode.
 */
const ignoreTransformCache: PluginOption = {
  name: 'ignore-transform-cache',
  enforce: 'pre',
  shouldTransformCachedModule: () => true,
};

export default defineConfig({
  plugins: [
    IS_DEV && ignoreTransformCache,
    watchPublicPlugin(),
    makeManifestPlugin({ outDir }),
    IS_DEV && watchRebuildPlugin({ reload: true, id: 'chrome-extension-hmr' }),
  ],
  publicDir: resolve(rootDir, 'public'),
  build: {
    lib: {
      name: 'BackgroundScript',
      fileName: 'background',
      formats: ['es'],
      entry: resolve(srcDir, 'background', 'index.ts'),
    },
    outDir,
    emptyOutDir: false,
    sourcemap: IS_DEV,
    minify: IS_PROD,
    reportCompressedSize: IS_PROD,
    watch: watchOption,
    rollupOptions: {
      external: ['chrome'],
    },
  },
});
