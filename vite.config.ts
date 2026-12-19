/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // The root .env holds server-only secrets (database password, SimpleFIN
  // credentials) and is rewritten at runtime (token claim). The client uses
  // no env vars, so point Vite's env loading at a directory without .env
  // files: nothing can leak into the bundle.
  envDir: 'server',
  server: {
    // `PORT=5174 bash init.sh` moves the web app; init.sh waits on the same port.
    port: Number(process.env.PORT) || 5173,
    strictPort: true,
    // All persistence goes through the local API server (server/main.ts).
    proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT ?? 5180}` },
  },
  preview: {
    proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT ?? 5180}` },
  },
  test: {
    globals: true,
    setupFiles: ['tests/setup.ts'],
    // Agents' git worktrees live in .claude/worktrees/ — copies of the whole repo whose tests aren't ours to run.
    exclude: [...configDefaults.exclude, '.claude/**', 'dist/**', 'dist-server/**', 'dist-desktop/**', 'release/**'],
    // GitHub's Mac and Windows machines are several times slower than a desk computer: the first CI run
    // failed four tests that open a database and run every migration, each a second or so past the 5 s default.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Vitest 4 replaced environmentMatchGlobs with projects.
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'src/services/**/*.test.ts',
            'src/db/**/*.test.ts',
            'server/**/*.test.ts',
            'desktop/**/*.test.ts',
            'tests/architecture/**/*.test.ts',
            'tests/db/**/*.test.ts',
            'tests/desktop/**/*.test.ts',
            'tests/scripts/**/*.test.ts',
            'tests/server/**/*.test.ts',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          include: ['src/components/**/*.test.{ts,tsx}', 'src/hooks/**/*.test.{ts,tsx}', 'tests/ui/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
