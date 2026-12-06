import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      // The real `vscode` module only exists inside the VS Code extension host.
      // Unit tests use a small in-memory stand-in; individual tests can still vi.mock('vscode').
      vscode: fileURLToPath(new URL('./src/test/mocks/vscode.ts', import.meta.url))
    }
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/test/**/*.test.ts'],
    testTimeout: 20000
  }
});
