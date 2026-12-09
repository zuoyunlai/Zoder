import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const isWindows = process.platform === "win32";

function readRequest(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function respond(res, result) {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

test(
  "zoderctl events reconnects and replays missed events exactly once",
  { skip: !isWindows, timeout: 30000 },
  async (t) => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zoderctl-events-"));
    const controlDir = path.join(dataRoot, "Zoder");
    fs.mkdirSync(controlDir, { recursive: true });
    const discoveryPath = path.join(controlDir, "local-control.json");
    const tokenPath = path.join(controlDir, "local-control.token");

    const writeDiscovery = (port, token) => {
      fs.writeFileSync(
        discoveryPath,
        JSON.stringify({ port, instanceId: `test-${port}`, version: "1" }),
      );
      fs.writeFileSync(tokenPath, token);
    };

    const events = [
      { seq: 1, schema: 1, type: "turn.start", sessionId: "s1", at: 1, data: {} },
      { seq: 2, schema: 1, type: "tool.start", sessionId: "s1", at: 2, data: {} },
      { seq: 3, schema: 1, type: "turn.end", sessionId: "s1", at: 3, data: {} },
    ];

    let secondServer = null;
    let secondClose = () => {};

    const startSecondServer = async () => {
      const server = http.createServer(async (req, res) => {
        assert.equal(req.headers.authorization, "Bearer rotated-token");
        const payload = await readRequest(req);
        const after = Number(payload.params?.after ?? 0);
        const replay = events.filter((event) => event.seq > after);
        respond(res, { schema: 1, seq: 3, resync: false, events: replay });
      });
      const port = await listen(server);
      secondServer = server;
      secondClose = () => server.close();
      writeDiscovery(port, "rotated-token");
    };

    let polls = 0;
    const firstServer = http.createServer(async (req, res) => {
      assert.equal(req.headers.authorization, "Bearer test-token");
      polls += 1;
      if (polls === 1) {
        await readRequest(req);
        respond(res, { schema: 1, seq: 0, resync: false, events: [] });
        return;
      }
      req.socket.destroy();
      firstServer.close();
      await startSecondServer();
    });
    const firstPort = await listen(firstServer);
    writeDiscovery(firstPort, "test-token");

    const child = spawn(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.resolve("scripts/zoderctl.ps1"),
        "events",
      ],
      {
        env: { ...process.env, LOCALAPPDATA: dataRoot },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    t.after(() => {
      child.kill();
      secondClose();
      firstServer.close();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    const eventLines = () =>
      stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line))
        .filter((event) => typeof event.seq === "number");

    const deadline = Date.now() + 20000;
    while (eventLines().length < events.length) {
      if (child.exitCode !== null) {
        assert.fail(
          `zoderctl exited with ${child.exitCode} before replaying events\nstdout:\n${stdout}\nstderr:\n${stderr}`,
        );
      }
      if (Date.now() > deadline) {
        assert.fail(
          `timed out waiting for replayed events\nstdout:\n${stdout}\nstderr:\n${stderr}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 700));

    assert.deepEqual(
      eventLines().map((event) => event.seq),
      [1, 2, 3],
      `stdout:\n${stdout}\nstderr:\n${stderr}`,
    );
    assert.match(stderr, /连接中断/);
    assert.ok(secondServer, "the client should reconnect to the new endpoint");
  },
);
