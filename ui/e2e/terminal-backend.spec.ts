import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { cleanTerminalOutput } from "../src/terminalBackend";

const agentPath = fileURLToPath(new URL("./fake-agent.mjs", import.meta.url));

test("terminal-hosted fake agent exposes raw terminal output and echoes user input", async () => {
  const child = spawn(process.execPath, [agentPath, "--terminal"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let raw = "";
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("terminal agent did not start")), 5000);
    child.stdout.on("data", (chunk) => {
      raw += String(chunk);
      if (raw.includes("> ")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("error", reject);
  });
  try {
    await ready;
    child.stdin.write("approve\r");
    await expect
      .poll(() => raw.includes("echo:approve"), { timeout: 5000 })
      .toBe(true);
    expect(raw).toContain("\u001b[32m");
    expect(cleanTerminalOutput(raw)).toContain("Terminal agent ready");
    expect(cleanTerminalOutput(raw)).toContain("echo:approve");
  } finally {
    child.stdin.end("exit\r");
    child.kill();
  }
});
