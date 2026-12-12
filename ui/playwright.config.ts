import { defineConfig } from "@playwright/test";

// Windows hands whole dynamic-port blocks to Hyper-V/WSL at boot (`netsh int
// ipv4 show excludedportrange`), and a reserved port kills the e2e step with
// EACCES before a single spec runs. 4173 is vite's own preview default; the
// override is the escape hatch when a later boot reserves it.
const previewPort = process.env.ZODER_E2E_PORT ?? "4173";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  use: {
    baseURL: `http://localhost:${previewPort}`,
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
      // Same WS shape, but backed by a real stdio child (EB T024).
      command: "node e2e/fake-agent.mjs --bridge-stdio 4400",
      port: 4400,
      reuseExistingServer: false,
    },
    {
      command: `npm run preview -- --host 127.0.0.1 --port ${previewPort} --strictPort`,
      url: `http://localhost:${previewPort}`,
      reuseExistingServer: false,
    },
  ],
});
