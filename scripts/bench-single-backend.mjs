#!/usr/bin/env node
/**
 * Single-backend prompt latency harness (NFR-007 / T050).
 *
 * Measures prompt -> first agent_message_chunk and prompt -> stopReason over a
 * real ACP WebSocket endpoint, using only Node built-ins. Run it against the
 * pre-change and post-change builds with the same model and network, then pass
 * the baseline file via ZODER_BENCH_BASELINE to check the <= 20% budget.
 *
 * Env:
 *   ZODER_BENCH_ACP_URL   ACP WebSocket URL (required), e.g. ws://127.0.0.1:4399/acp?token=...
 *   ZODER_BENCH_PROMPT    prompt text (default "Reply with exactly: ok")
 *   ZODER_BENCH_SAMPLES   sample count (default 10)
 *   ZODER_BENCH_BASELINE  optional baseline JSON from an earlier run
 *   ZODER_BENCH_OUT       optional result JSON output path
 */
import { writeFileSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";

const url = process.env.ZODER_BENCH_ACP_URL;
const stdioIndex = process.argv.indexOf("--stdio");
const stdioCommand = stdioIndex >= 0 ? process.argv.slice(stdioIndex + 1) : null;
if (!url && (!stdioCommand || stdioCommand.length === 0)) {
  console.error("Set ZODER_BENCH_ACP_URL or pass --stdio <command> [args...]");
  process.exit(2);
}
const prompt = process.env.ZODER_BENCH_PROMPT ?? "Reply with exactly: ok";
const samples = Number(process.env.ZODER_BENCH_SAMPLES ?? 10);
const baselinePath = process.env.ZODER_BENCH_BASELINE;
const outPath = process.env.ZODER_BENCH_OUT;
const budget = 1.2;

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[index];
}

async function run() {
  let onMessage;
  let sendLine;
  let closeTransport;
  if (url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("websocket error")), {
        once: true,
      });
    });
    onMessage = (handler) =>
      ws.addEventListener("message", (event) => {
        try {
          handler(JSON.parse(String(event.data)));
        } catch {
          // ignore malformed frames
        }
      });
    sendLine = (message) => ws.send(JSON.stringify(message));
    closeTransport = () => ws.close(1000, "done");
  } else {
    const [command, ...args] = stdioCommand;
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, GOOSE_DISABLE_TELEMETRY: "1" },
    });
    let buffer = "";
    let handler = () => {};
    onMessage = (next) => {
      handler = next;
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        try {
          handler(JSON.parse(line));
        } catch {
          // ignore non-JSON log lines
        }
      }
    });
    sendLine = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    closeTransport = () => {
      try {
        child.stdin.end();
      } catch {
        // already closed
      }
      child.kill();
    };
  }
  let nextId = 1;
  const pending = new Map();
  let firstChunkAt = null;
  onMessage((message) => {
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message ?? "rpc error"));
      else resolve(message.result);
      return;
    }
    if (
      firstChunkAt === null &&
      message.method === "session/update" &&
      message.params?.update?.sessionUpdate === "agent_message_chunk"
    ) {
      firstChunkAt = performance.now();
    }
  });
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      sendLine({ jsonrpc: "2.0", id, method, params });
    });

  await rpc("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      elicitation: { form: {} },
    },
    clientInfo: { name: "Zoder-Bench", version: "0.3.1" },
  });
  const created = await rpc("session/new", {
    cwd: process.env.ZODER_BENCH_CWD ?? "C:\\",
    mcpServers: [],
  });
  const sessionId = created.sessionId;
  const firstChunks = [];
  const totalMs = [];
  for (let index = 0; index < samples; index += 1) {
    firstChunkAt = null;
    const started = performance.now();
    await rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prompt }],
    });
    const ended = performance.now();
    totalMs.push(Math.round((ended - started) * 10) / 10);
    firstChunks.push(
      firstChunkAt === null
        ? Math.round((ended - started) * 10) / 10
        : Math.round((firstChunkAt - started) * 10) / 10,
    );
  }
  try {
    await rpc("session/cancel", { sessionId });
  } catch {
    // cancel is best-effort after the samples.
  }
  closeTransport();
  const summary = {
    firstChunkP50: percentile(firstChunks, 0.5),
    firstChunkP95: percentile(firstChunks, 0.95),
    totalP50: percentile(totalMs, 0.5),
    totalP95: percentile(totalMs, 0.95),
    samples,
    prompt,
  };
  const result = { measuredAt: new Date().toISOString(), summary, firstChunks, totalMs };
  if (outPath) writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  if (baselinePath) {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")).summary;
    const ratio = (current, before) => (before > 0 ? current / before : 1);
    const firstRatio = ratio(summary.firstChunkP50, baseline.firstChunkP50);
    const totalRatio = ratio(summary.totalP50, baseline.totalP50);
    console.log(
      `baseline firstChunkP50 ratio=${firstRatio.toFixed(3)} totalP50 ratio=${totalRatio.toFixed(3)}`,
    );
    if (firstRatio > budget || totalRatio > budget) {
      console.error("latency regression exceeds 20% budget");
      process.exit(1);
    }
  }
}

run().catch((error) => {
  console.error(error.message ?? String(error));
  process.exit(1);
});
