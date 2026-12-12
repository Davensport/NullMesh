import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const desktopPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')
) as { version: string };

export default defineConfig({
  plugins: [react()],
  base: './',
  define: {
    __NULLMESH_VERSION__: JSON.stringify(desktopPkg.version),
  },
  resolve: {
    alias: {
      '@nullmesh/core': path.resolve(__dirname, '../../packages/core/src/index.ts'),
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
