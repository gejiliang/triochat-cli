import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  bundle: true,
  splitting: false,
  clean: true,
  banner: { js: '#!/usr/bin/env node' },
  // 运行时依赖保持 external，其余（含 ../src/lib 源码）全部内联
  external: ['openai', /^react($|\/)/, /^ink($|\/)/, 'ink-text-input'],
  noExternal: [/^@\//],
  tsconfig: './tsconfig.json',
})
