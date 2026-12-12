import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@nullmesh/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
      '@nullmesh/signaling': path.resolve(__dirname, 'packages/signaling/src/server.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'packages/core/test/**/*.test.ts',
      'packages/signaling/test/**/*.test.ts',
      'apps/desktop/test/**/*.test.ts',
      'tests/integration/**/*.test.ts',
    ],
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
