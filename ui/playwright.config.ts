import { defineConfig } from "@playwright/test";
import {
  BRIDGE_AGENT_PORT,
  FAKE_AGENT_PORT,
  PREVIEW_PORT,
} from "./e2e/ports.mjs";

// Windows hands whole dynamic-port blocks to Hyper-V/WSL at boot (`netsh int
// ipv4 show excludedportrange`), and a reserved port kills the e2e step with
// EACCES before a single spec runs. 4173 is vite's own preview default; the
// override is the escape hatch when a later boot reserves it.
//
// `ZODER_E2E_PORT` moves the two fake-agent servers with it (one value ->
// preview `<n>`, fake agent `<n> + 1`, bridge `<n> + 2`), so a parallel
// worktree never fights over the pinned 4399/4400 pair. See `e2e/ports.mjs`.
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  use: {
    baseURL: `http://localhost:${PREVIEW_PORT}`,
    channel: "chrome",
    headless: true,
  },
  webServer: [
    {
      command: "node e2e/fake-agent.mjs",
      port: FAKE_AGENT_PORT,
      reuseExistingServer: false,
    },
    {
      // Same WS shape, but backed by a real stdio child (EB T024).
      command: `node e2e/fake-agent.mjs --bridge-stdio ${BRIDGE_AGENT_PORT}`,
      port: BRIDGE_AGENT_PORT,
      reuseExistingServer: false,
    },
    {
      command: `npm run preview -- --host 127.0.0.1 --port ${PREVIEW_PORT} --strictPort`,
      url: `http://localhost:${PREVIEW_PORT}`,
      reuseExistingServer: false,
    },
  ],
});
