#!/usr/bin/env node
// Nightly smoke test for the sidecar ACP contract.
//
// Spawns a real engine binary, waits for its secret-key gated `/ready` probe,
// then drives `initialize` and `session/new` over the ACP WebSocket. No prompt
// is ever sent, so the check needs no model credentials and no network.
//
// Usage: ZODER_ENGINE_BIN=<path to engine binary> npm --prefix ui run test:sidecar-contract
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const WAIT_MS = 30_000;
const POLL_MS = 250;
const REDACTED = "***";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const uiVersion = JSON.parse(
  readFileSync(join(repoRoot, "ui", "package.json"), "utf8"),
).version;

let token = "";
const redact = (text) => (token ? text.split(token).join(REDACTED) : text);

function fail(message, detail) {
  console.error(`sidecar-contract: ${redact(message)}`);
  if (detail) console.error(redact(detail));
  process.exitCode = 1;
}

function resolveBinary(raw) {
  const trimmed = raw.trim();
  if (isAbsolute(trimmed)) return trimmed;
  const fromRepo = resolve(repoRoot, trimmed);
  if (existsSync(fromRepo)) return fromRepo;
  return resolve(process.cwd(), trimmed);
}

/**
 * Config/state env pointing at the throwaway home. Without this the engine
 * would open the real goose config and session store, so a smoke run would
 * leave rows and logs behind in the developer's profile. This is the same
 * isolation `spawn_goose` in apps/desktop/src-tauri/src/goose.rs applies.
 */
function homeEnv(home) {
  if (process.platform === "win32") return { APPDATA: home };
  return {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
  };
}

/** Listening TCP ports owned by `pid`, read from the OS socket table. */
function listeningPorts(pid) {
  const ports = [];
  const add = (value) => {
    const port = Number.parseInt(value, 10);
    if (port > 0 && !ports.includes(port)) ports.push(port);
  };

  if (process.platform === "win32") {
    // netstat -ano rows: TCP <local> <remote> LISTENING <pid>
    const table = execFileSync("netstat", ["-ano"], {
      encoding: "utf8",
      windowsHide: true,
    });
    for (const line of table.split(/\r?\n/)) {
      const match = /^\s*TCP\s+\S*:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
      if (!match) continue;
      if (Number.parseInt(match[2], 10) !== pid) continue;
      add(match[1]);
    }
    return ports;
  }

  const table = execFileSync("lsof", ["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-p", String(pid)], {
    encoding: "utf8",
  });
  for (const line of table.split(/\r?\n/)) {
    const match = /\s(\d+)\s+\(LISTEN\)\s*$/.exec(line);
    if (match) add(match[1]);
  }
  return ports;
}

async function readyPort(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/ready`, {
      headers: { "X-Secret-Key": token },
      signal: AbortSignal.timeout(2_000),
    });
    if (response.status !== 200) return false;
    return (await response.text()).includes("ok");
  } catch {
    return false;
  }
}

function openSocket(url, limitMs) {
  return new Promise((resolveOpen, rejectOpen) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.terminate();
      rejectOpen(new Error("websocket handshake timed out"));
    }, limitMs);
    const settle = (error) => {
      clearTimeout(timer);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onError);
      if (error) rejectOpen(error);
      else resolveOpen(socket);
    };
    const onOpen = () => settle();
    const onError = () => settle(new Error("websocket handshake failed"));
    socket.addEventListener("open", onOpen);
    socket.addEventListener("error", onError);
  });
}

/** Minimal JSON-RPC 2.0 request/response over the ACP socket. */
function rpc(socket, id, method, params, limitMs) {
  return new Promise((resolveRpc, rejectRpc) => {
    const timer = setTimeout(() => {
      socket.removeEventListener("message", onMessage);
      rejectRpc(new Error(`${method} timed out`));
    }, limitMs);
    const onMessage = (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.id !== id) return;
      clearTimeout(timer);
      socket.removeEventListener("message", onMessage);
      if (message.error) {
        const error = message.error;
        rejectRpc(new Error(`${method} failed: ${error.message ?? JSON.stringify(error)}`));
        return;
      }
      resolveRpc(message.result);
    };
    socket.addEventListener("message", onMessage);
    socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });
}

async function main() {
  const raw = process.env.ZODER_ENGINE_BIN;
  if (!raw || !raw.trim()) {
    console.error(
      "ZODER_ENGINE_BIN is required; point it at a built zoder-engine binary " +
        "(absolute, or repo-relative such as apps/desktop/src-tauri/binaries/zoder-engine-x86_64-pc-windows-msvc.exe)",
    );
    process.exit(2);
  }
  const bin = resolveBinary(raw);
  if (!existsSync(bin)) {
    console.error(`ZODER_ENGINE_BIN does not exist: ${bin}`);
    process.exit(2);
  }

  token = randomBytes(16).toString("hex");
  const home = mkdtempSync(join(tmpdir(), "zoder-sidecar-contract-"));
  let stderr = "";
  let socket = null;
  let child = null;
  let port = 0;

  try {
    child = spawn(
      bin,
      ["serve", "--host", "127.0.0.1", "--port", "0", "--enable-scheduler"],
      {
        cwd: home,
        env: {
          ...process.env,
          ...homeEnv(home),
          GOOSE_DISABLE_TELEMETRY: "1",
          GOOSE_SERVER__SECRET_KEY: token,
          // `session/new` resolves a provider and a model before returning, and
          // both are required even though no prompt is ever sent. The names are
          // placeholders for a contract check: resolution reads the static
          // catalog, so nothing is contacted and no API key is needed.
          GOOSE_PROVIDER: "openai",
          GOOSE_MODEL: "gpt-4o-mini",
        },
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      },
    );
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      // Bounded so a chatty engine cannot exhaust memory.
      if (stderr.length < 64_000) stderr += chunk;
    });
    // Surfaces ENOENT and early exits without waiting for the full deadline.
    let childError = null;
    let childExit = null;
    child.on("error", (error) => {
      childError = error;
    });
    child.on("exit", (code, signal) => {
      childExit = { code, signal };
    });

    // 1) Discover the next port the engine listens on and probe /ready.
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      if (childError) throw childError;
      if (childExit) {
        throw new Error(
          `engine exited before /ready (code=${childExit.code}, signal=${childExit.signal})`,
        );
      }
      const candidates = listeningPorts(child.pid ?? 0);
      for (const candidate of candidates) {
        if (await readyPort(candidate)) {
          port = candidate;
          break;
        }
      }
      if (port) break;
      if (Date.now() >= deadline) {
        throw new Error(
          `timed out after ${WAIT_MS} ms waiting for /ready; listening ports: [${
            candidates.join(", ") || "none"
          }]`,
        );
      }
      await new Promise((wait) => setTimeout(wait, POLL_MS));
    }
    console.log("ready");

    // 2) ACP initialize, shaped exactly like ui/src/acp/connection.ts.
    socket = await openSocket(
      `ws://127.0.0.1:${port}/acp?token=${encodeURIComponent(token)}`,
      WAIT_MS,
    );
    const initialized = await rpc(
      socket,
      1,
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
          _meta: {
            goose: {
              customNotifications: true,
              toolCallLabelEnrichment: true,
            },
          },
        },
        clientInfo: { name: "Zoder", version: uiVersion },
      },
      WAIT_MS,
    );
    if (!initialized || typeof initialized !== "object" || !initialized.agentCapabilities) {
      throw new Error(
        `initialize result is missing agentCapabilities: ${JSON.stringify(initialized)}`,
      );
    }
    console.log("initialize ok");

    // 3) session/new in the temp home; no prompt follows.
    const session = await rpc(
      socket,
      2,
      "session/new",
      { cwd: home, mcpServers: [] },
      WAIT_MS,
    );
    if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
      throw new Error(`session/new returned no sessionId: ${JSON.stringify(session)}`);
    }
    console.log("session/new ok");
  } catch (error) {
    fail(`failed: ${error instanceof Error ? error.message : String(error)}`, stderr.trim());
  } finally {
    if (socket) {
      try {
        socket.close();
      } catch {
        // already gone
      }
    }
    if (child && child.exitCode === null && !child.killed) {
      child.kill();
      // Bounded wait so a stuck child cannot hang the job; the timer is
      // cleared once the process is gone so it never keeps the loop alive.
      // `close` also covers a spawn that never produced an `exit`.
      await new Promise((done) => {
        const timer = setTimeout(done, 5_000);
        const finish = () => {
          clearTimeout(timer);
          done();
        };
        child.once("exit", finish);
        child.once("close", finish);
      });
    }
    // Drop the socket handle if the peer never completed the close handshake.
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.terminate();
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      console.error(redact(`sidecar-contract: could not remove ${home}: ${error}`));
      process.exitCode = 1;
    }
  }
}

await main();
