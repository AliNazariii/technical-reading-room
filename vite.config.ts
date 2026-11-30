import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

function appServiceWorker(): Plugin {
  let outputDirectory: string;

  return {
    name: 'reading-room-service-worker',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
    async writeBundle() {
      const worker = await readFile(new URL('./config/service-worker.js', import.meta.url), 'utf8');
      const hash = createHash('sha256').update(worker);
      const entries = await readdir(outputDirectory, { recursive: true, withFileTypes: true });
      const assets = entries
        .filter((entry) => entry.isFile() && entry.name !== 'sw.js' && !entry.name.startsWith('.') && !entry.name.endsWith('.map'))
        .map((entry) => join(entry.parentPath, entry.name).slice(outputDirectory.length + 1))
        .sort();

      for (const asset of assets) {
        hash.update(asset).update('\0').update(await readFile(join(outputDirectory, asset))).update('\0');
      }

      const assetUrls = assets.map((asset) => asset.split(/[\\/]/).map(encodeURIComponent).join('/'));
      const source = worker
        .replace('__BUILD_VERSION__', hash.digest('hex').slice(0, 16))
        .replace('/* BUILT_ASSETS */ []', JSON.stringify(assetUrls));
      await writeFile(join(outputDirectory, 'sw.js'), source);
    },
  };
}

const base = process.env.PAGES_BASE ?? './';
if (base !== './' && !/^\/(?:[A-Za-z0-9._-]+\/)*$/.test(base)) {
  throw new Error('PAGES_BASE must be a path with leading and trailing slashes, such as /technical-reading-room/.');
}

export default defineConfig({
  base,
  plugins: [react(), appServiceWorker()],
  build: { target: 'es2022' },
});
