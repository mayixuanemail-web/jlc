import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/test/**/*.test.ts', 'benchmarks/**/*.test.ts'],
    environmentMatchGlobs: [
      ['packages/web/test/**/*.test.tsx', 'jsdom'],
    ],
    testTimeout: 90_000,
    hookTimeout: 60_000,
  },
});
