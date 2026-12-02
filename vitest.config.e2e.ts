import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // The real app against a remote database (Neon): allow for round trips and a cold start.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
