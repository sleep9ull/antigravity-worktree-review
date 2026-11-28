import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { renameSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function readRootVersion(): string {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
    );
    if (
      typeof raw === 'object' &&
      raw !== null &&
      'version' in raw &&
      typeof (raw as { version: unknown }).version === 'string'
    ) {
      return (raw as { version: string }).version.trim() || '0.1.0';
    }
  } catch {
    // fallback
  }
  return '0.1.0';
}

const appVersion = readRootVersion();

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [
    react(),
    viteSingleFile(),
    {
      name: 'rename-index-to-app',
      closeBundle() {
        const distDir = join(import.meta.dirname, 'dist');
        const idx = join(distDir, 'index.html');
        const app = join(distDir, 'app.html');
        if (existsSync(idx)) {
          renameSync(idx, app);
        }
      },
    },
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
  },
});
