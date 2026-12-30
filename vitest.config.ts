import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    setupFiles: ['tests/setup.ts'],
    // `pnpm test:changed` follows imports. Tests reach these files without importing them, so a change here runs every test.
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      '**/pnpm-lock.yaml',
      '**/tsconfig.json',
      '**/migrations/**',
      '**/integrations/**',
      '**/src/server/cli.ts',
      '**/tests/setup.ts',
    ],
  },
});
