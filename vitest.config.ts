import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // マシンのタイムゾーンに依存しないよう固定する（CI と同じ UTC）
    env: { TZ: 'UTC' },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/cli/index.ts', 'src/index.ts'],
      reporter: ['text', 'text-summary'],
    },
  },
});
