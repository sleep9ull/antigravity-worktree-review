import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export default defineConfig({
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
