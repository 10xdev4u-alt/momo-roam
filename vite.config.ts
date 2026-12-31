import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

/** Path the built UI is served under (Cloudflare tunnel path rule on momo.iac.indevs.in). */
export const BASE_PATH = '/momo-roam/';

/** Emit dist/sw.js with the hashed shell assets injected so the worker can precache them. */
function serviceWorkerPlugin(): Plugin {
  return {
    name: 'momo-roam-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const shell = new Set<string>([
        BASE_PATH,
        `${BASE_PATH}index.html`,
        `${BASE_PATH}manifest.webmanifest`,
        `${BASE_PATH}apple-touch-icon.png`,
      ]);
      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName.endsWith('.map')) continue;
        // Precache the boot shell (entry JS/CSS + fonts); Shiki's lazy language chunks
        // are cached on first use by the worker's runtime handler instead.
        const isEntry = /^assets\/index-[^/]+\.(js|css)$/.test(fileName);
        const isFont = /\.woff2$/.test(fileName) && !/KaTeX_/.test(fileName);
        if (isEntry || isFont || item.type === 'asset' && fileName === 'sw.js') {
          if (fileName !== 'sw.js') shell.add(`${BASE_PATH}${fileName}`);
        }
      }
      for (const icon of ['icon-192.png', 'icon-512.png', 'maskable-512.png']) {
        shell.add(`${BASE_PATH}icons/${icon}`);
      }
      const template = readFileSync(path.join(root, 'src', 'sw.template.js'), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template
          .replace('__SHELL_ASSETS__', JSON.stringify([...shell]))
          .replace('__BASE__', JSON.stringify(BASE_PATH)),
      });
    },
  };
}

export default defineConfig({
  base: BASE_PATH,
  plugins: [react(), serviceWorkerPlugin()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1600,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['src/sw.template.js'],
  },
});
