import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:5176",
    headless: false,
    launchOptions: { slowMo: 250 },
    viewport: { width: 1280, height: 800 },
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run build && npx vite preview --port 5176 --strictPort",
    url: "http://localhost:5176",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
