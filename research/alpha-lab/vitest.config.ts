import { defineConfig } from 'vitest/config';

/**
 * The research harness is deliberately independent of the dApp's toolchain: no
 * React, no jsdom, no path aliases, so it runs from a clean checkout without
 * installing the frontend workspace.
 */
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: false,
  },
});
