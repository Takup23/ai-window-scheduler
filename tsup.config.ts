import { defineConfig } from 'tsup';

export default defineConfig([
  {
    // CLI 実行ファイル（shebang 付き）
    entry: { cli: 'src/cli/index.ts' },
    format: ['esm'],
    target: 'node22',
    platform: 'node',
    clean: true,
    sourcemap: false,
    banner: { js: '#!/usr/bin/env node' },
  },
  {
    // ライブラリとして利用する場合の公開 API
    entry: { index: 'src/index.ts' },
    format: ['esm'],
    target: 'node22',
    platform: 'node',
    dts: true,
    sourcemap: false,
  },
]);
