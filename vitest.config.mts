import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    env: { NODE_ENV: 'test' },
    clearMocks: true,
    restoreMocks: true,
    unstubEnvs: true,
    testTimeout: 5000,
    hookTimeout: 10000,
  },
});
