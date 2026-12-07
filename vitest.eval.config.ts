import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** Ava's eval (lab/eval): real models, so it is kept out of `pnpm test` and run with `pnpm eval`. */
export default defineConfig({
  resolve: {
    alias: {
      '@core': resolve('src/core'),
      '@shared': resolve('src/shared'),
      '@renderer': resolve('src/renderer/src')
    }
  },
  test: {
    name: 'eval',
    environment: 'node',
    include: ['lab/eval/**/*.eval.ts'],
    testTimeout: 600_000,
    hookTimeout: 120_000,
    fileParallelism: false
  }
})
