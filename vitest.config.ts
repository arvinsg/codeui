import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/dist-server/**', '**/.git/**', '**/e2e/**'],
  },
});
