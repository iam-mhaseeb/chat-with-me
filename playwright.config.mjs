import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PORT || 8791);

export default defineConfig({
  testDir: "tests/e2e",
  workers: 1, // the tests share one stand-in server
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: { command: "node tests/e2e/server.mjs", url: `http://localhost:${PORT}`, env: { PORT: String(PORT) } },
});
