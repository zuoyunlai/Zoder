#!/usr/bin/env node
// Nightly smoke test for the sidecar ACP contract.
//
// Spawns a real engine binary, waits for an authenticated readiness probe
// (the MCP app proxy route, which validates the per-run secret), then drives
// `initialize`, `session/new` and `session/load` over the ACP WebSocket. No prompt
// is ever sent, so the check needs no model credentials and no network.
//
// Usage: ZODER_ENGINE_BIN=<path to engine binary> npm --prefix ui run test:sidecar-contract
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const WAIT_MS = 30_000;
// `session/load` is bounded more loosely than the other steps: loading
// activates the session, and session activation is where SessionStart hooks
// run. A developer machine with global Claude plugin hooks can spend minutes
// there (measured ~2 min on the reference machine, in a hook that provisions a
// Python venv per project directory), while the nightly runner has no such
// plugins and answers in well under a second. Still finite, so a wedged engine
// fails the run instead of hanging the job.
const LOAD_WAIT_MS = 240_000;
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
 *
 * `GOOSE_PATH_ROOT` is set by the caller after these: the engine resolves
 * config/data/state/plugins/agents from it ahead of the per-OS defaults, so
 * redirecting APPDATA/HOME alone is not enough when the developer's shell has
 * it exported.
 */
function homeEnv(home) {
  if (process.platform === "win32") {
    // APPDATA is the profile directory the engine reads and writes.
    // LOCALAPPDATA and USERPROFILE are best effort: Windows resolves the real
    // profile through the shell API rather than these variables, but anything
    // that does consult them stays inside the throwaway home.
    return { APPDATA: home, LOCALAPPDATA: home, USERPROFILE: home };
  }
  return {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
  };
}

/** Last socket-table failure, surfaced if the run times out waiting for readiness. */
let tableError = "";

/**
 * Run the OS socket-table command with a bounded runtime and output. A wedged
 * or missing command reports no ports, which the caller retries until the
 * overall deadline instead of stalling or throwing out of the poll loop.
 */
function readSocketTable(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    tableError = error instanceof Error ? error.message : String(error);
    return "";
  }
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
    const table = readSocketTable("netstat", ["-ano"]);
    for (const line of table.split(/\r?\n/)) {
      const match = /^\s*TCP\s+\S*:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
      if (!match) continue;
      if (Number.parseInt(match[2], 10) !== pid) continue;
      add(match[1]);
    }
    return ports;
  }

  const table = readSocketTable("lsof", ["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-p", String(pid)]);
  for (const line of table.split(/\r?\n/)) {
    const match = /\s(\d+)\s+\(LISTEN\)\s*$/.exec(line);
    if (match) add(match[1]);
  }
  return ports;
}

async function readyPort(port) {
  // No `/ready` patch: reuse the upstream MCP app proxy shell, which returns
  // 401 for a wrong secret and a distinctive page only for the real sidecar.
  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/mcp-app-proxy?secret=${encodeURIComponent(token)}`,
      { signal: AbortSignal.timeout(2_000) },
    );
    if (response.status !== 200) return false;
    return (await response.text()).includes("MCP App Sandbox");
  } catch {
    return false;
  }
}

function openSocket(url, limitMs) {
  const socket = new WebSocket(url);
  // A listener stays attached for the socket's whole life. `ws` treats an
  // `error` with no listener as an uncaught exception, and errors after the
  // handshake (ECONNRESET while the peer closes, a broken pipe on terminate)
  // are routine. Uncaught, that would unwind past the `finally` in `main()`
  // and leak both the child process and the temp home.
  socket.addEventListener("error", () => {});

  return new Promise((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => {
      socket.terminate();
      rejectOpen(new Error("websocket handshake timed out"));
    }, limitMs);
    const settle = (error) => {
      clearTimeout(timer);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onHandshakeError);
      if (error) rejectOpen(error);
      else resolveOpen(socket);
    };
    const onOpen = () => settle();
    const onHandshakeError = () => settle(new Error("websocket handshake failed"));
    socket.addEventListener("open", onOpen);
    socket.addEventListener("error", onHandshakeError);
  });
}

/** Minimal JSON-RPC 2.0 request/response over the ACP socket. */
function rpc(socket, id, method, params, limitMs) {
  return new Promise((resolveRpc, rejectRpc) => {
    // Bounded like everything else, and cut short the moment the socket dies:
    // waiting out the full deadline for a response that can no longer arrive
    // only delays cleanup.
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("error", onSocketGone);
      socket.removeEventListener("close", onSocketGone);
    };
    const onMessage = (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.id !== id) return;
      cleanup();
      if (message.error) {
        const error = message.error;
        rejectRpc(new Error(`${method} failed: ${error.message ?? JSON.stringify(error)}`));
        return;
      }
      resolveRpc(message.result);
    };
    const onSocketGone = () => {
      cleanup();
      rejectRpc(new Error(`${method} failed: the socket closed before its response`));
    };
    const timer = setTimeout(() => {
      cleanup();
      rejectRpc(new Error(`${method} timed out`));
    }, limitMs);
    socket.addEventListener("message", onMessage);
    socket.addEventListener("error", onSocketGone);
    socket.addEventListener("close", onSocketGone);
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
          // Set last, and absolutely: the engine resolves config/data/state/
          // plugins/agents from GOOSE_PATH_ROOT ahead of APPDATA/HOME, so an
          // inherited value would send the run to that root instead of the
          // temp home.
          GOOSE_PATH_ROOT: home,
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

    // 1) Discover the next port the engine listens on and probe readiness.
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      if (childError) throw childError;
      if (childExit) {
        throw new Error(
          `engine exited before readiness (code=${childExit.code}, signal=${childExit.signal})`,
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
          `timed out after ${WAIT_MS} ms waiting for readiness; listening ports: [${
            candidates.join(", ") || "none"
          }]${tableError ? `; last socket-table error: ${tableError}` : ""}`,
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
    // The bundled sidecar must declare the same deep contract as the UI
    // manifest (ADR 0009 / backend-contract FR-002). A missing or stale
    // declaration would silently degrade every deep capability in the UI.
    {
      const manifest = JSON.parse(
        readFileSync(join(repoRoot, "ui", "src", "backendContract.json"), "utf8"),
      );
      const declared = initialized.agentCapabilities?._meta?.zoder?.deepContract;
      const expected = (manifest.deepCapabilities ?? []).map((entry) => entry.id);
      const actual = Array.isArray(declared?.capabilities) ? declared.capabilities : [];
      if (
        declared?.version !== manifest.contractVersion ||
        actual.length !== expected.length ||
        !expected.every((id) => actual.includes(id))
      ) {
        throw new Error(
          `deepContract mismatch: expected version ${manifest.contractVersion} with [${expected.join(", ")}], got ${JSON.stringify(declared)}`,
        );
      }
    }
    console.log("initialize ok (deepContract declared)");

    // 2b) The app ships its Zoder methodology skills as ordinary files in
    // `<goose config dir>/skills/<name>/SKILL.md` instead of compiled builtins
    // (see apps/desktop/src-tauri/src/skill_pack.rs). With GOOSE_PATH_ROOT set
    // above, the engine's config dir is `<home>/config`, so this proves the
    // upstream skill discovery still picks up an app-provided skill there. If
    // an upstream upgrade ever stops scanning config_dir/skills, the bundled
    // methodology skills would silently disappear from the product.
    {
      const skillDir = join(home, "config", "skills", "zoder-contract-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        "---\nname: zoder-contract-skill\ndescription: Zoder sidecar contract smoke skill\n---\n\nSmoke pack body.\n",
      );
      const listed = await rpc(
        socket,
        99,
        "_goose/unstable/sources/list",
        { type: "skill", projectDir: home, includeProjectSources: false },
        WAIT_MS,
      );
      const found = (listed?.sources ?? []).find(
        (source) => source.name === "zoder-contract-skill",
      );
      if (!found) {
        throw new Error(
          "skill in <goose config dir>/skills was not discovered by _goose/unstable/sources/list",
        );
      }
      if (found.global !== true) {
        throw new Error(`config-dir skill should be global, got global=${found.global}`);
      }
    }
    console.log("config-dir skill discovered ok (global)");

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

    // 4) session/load for that session, same params shape the UI sends in
    // connection.ts `loadSession`. This is the path the store's replay capture
    // rides on, so a load that errors is a contract break the smoke must catch.
    // The replay content itself is not asserted: an empty session legitimately
    // replays nothing, and the ordering of replayed chunks is covered by unit
    // tests rather than by this no-prompt smoke.
    const loaded = await rpc(
      socket,
      3,
      "session/load",
      { sessionId: session.sessionId, cwd: home, mcpServers: [] },
      LOAD_WAIT_MS,
    );
    if (!loaded || typeof loaded !== "object") {
      throw new Error(
        `session/load did not return an object: ${JSON.stringify(loaded)}`,
      );
    }
    console.log("session/load ok");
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
