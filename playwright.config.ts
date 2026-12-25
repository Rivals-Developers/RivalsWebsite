import { defineConfig } from '@playwright/test'

const PORT = 5185

/** Whole flows in a real browser, against `npm run sandbox`: local database, invented data. */
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/league.ts',
  // The tests share one database and one pair of teams.
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure' },
  webServer: {
    command: `npm run sandbox -- --port ${PORT} --strictPort`,
    port: PORT,
    // CI downloads the database images first.
    timeout: process.env.CI ? 600_000 : 180_000,
    // Sandbox players don't exist at Riot, so never look them up.
    env: { HENRIKDEV_API_KEY: '' },
  },
})
