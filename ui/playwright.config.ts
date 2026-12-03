import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  use: {
    baseURL: "http://localhost:5183",
    channel: "chrome",
    headless: true,
  },
  webServer: [
    {
      command: "node e2e/fake-agent.mjs",
      port: 4399,
      reuseExistingServer: false,
    },
    {
      command: "npm run preview -- --host 127.0.0.1 --port 5183 --strictPort",
      url: "http://localhost:5183",
      reuseExistingServer: false,
    },
  ],
});
