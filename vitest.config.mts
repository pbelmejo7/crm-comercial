import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 15000,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['test/unit/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'db',
          environment: 'node',
          include: ['test/db/**/*.db.test.ts'],
          globalSetup: ['./test/db/global-setup.ts'],
          fileParallelism: false,
          hookTimeout: 120000,
        },
      },
    ],
  },
});
