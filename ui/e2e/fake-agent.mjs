import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { BRIDGE_AGENT_PORT, FAKE_AGENT_PORT } from "./ports.mjs";

// The ports come from `ZODER_E2E_PORT` (see `ports.mjs`): unset uses the
// defaults 4173/4399/4400, and a single value moves all three ports together.
const PORT = FAKE_AGENT_PORT;
const BRIDGE_PORT = BRIDGE_AGENT_PORT;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Web pairing handshake: the browser exchanges the link token for the one it keeps. */
function servePair(req, res) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  if (req.method === "POST" && req.url?.split("?")[0] === "/pair") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      let token = "";
      try {
        token = JSON.parse(body).token ?? "";
      } catch {
        // invalid JSON falls through to rejection
      }
      if (token !== "test-token") {
        res.writeHead(403, CORS);
        res.end();
        return;
      }
      res.writeHead(200, { ...CORS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: "test-token" }));
    });
    return;
  }
  res.writeHead(404);
  res.end();
}

let serverRequestId = 1000;

/**
 * The default mode (the resolved fake-agent port): an in-process stand-in for
 * the goose engine, so it reports the goose identity the capability gate keys
 * on. Only the default branch builds this server; a `--stdio` child must not
 * construct one, even though a server that never listens would be harmless.
 * The relay builds its own WS server for its own port elsewhere.
 */
function startDefaultServer() {
  const server = createServer(servePair);
  const wss = new WebSocketServer({ server, path: "/acp" });
  wss.on("connection", (socket, request) =>
    handleDefaultConnection(socket, request, wss),
  );
  server.listen(PORT);
  process.stderr.write(`[fake] listening on ${PORT}\n`);
}

function modeState() {
  return {
    currentModeId: "auto",
    availableModes: [
      { id: "auto", name: "auto" },
      { id: "approve", name: "approve" },
    ],
  };
}

function configOptions(provider = "zoder-deepseek") {
  const isGlm = provider === "zoder-glm";
  return [
    {
      id: "provider",
      name: "Provider",
      type: "select",
      currentValue: provider,
      options: [
        { value: "zoder-deepseek", name: "DeepSeek" },
        { value: "zoder-glm", name: "GLM" },
      ],
    },
    {
      id: "model",
      name: "Model",
      type: "select",
      currentValue: isGlm ? "glm-4.5" : "fake-1",
      options: isGlm
        ? [{ value: "glm-4.5", name: "glm-4.5" }]
        : [{ value: "fake-1", name: "fake-1" }],
    },
  ];
}

function handleDefaultConnection(socket, request, wss) {
  const url = new URL(request.url ?? "", `http://127.0.0.1:${PORT}`);
  if (url.searchParams.get("token") !== "test-token") {
    socket.close();
    return;
  }

  let sessionId = null;
  let sessionProvider = "zoder-deepseek";
  let heldPromptId = null;
  let messageSeq = 0;
  let sessionSeq = 0;
  let forkSeq = 0;
  const pendingResponses = new Map();
  const conversations = new Map([
    [
      "fake-session-1",
      {
        title: "Fake 会话",
        cwd: "C:\\",
        parentId: null,
        messages: [
          { id: "history-user-1", role: "user", text: "历史问题", created: 1 },
          {
            id: "history-answer-1",
            role: "assistant",
            text: "历史回答",
            created: 2,
          },
        ],
      },
    ],
  ]);

  const send = (message) => socket.send(JSON.stringify(message));
  const respond = (id, result) =>
    send({ jsonrpc: "2.0", id, result });
  const notify = (update) =>
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update },
    });
  const notifyTo = (targetSessionId, update) =>
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: targetSessionId, update },
    });
  const requestElicitation = () =>
    new Promise((resolve) => {
      const id = serverRequestId++;
      pendingResponses.set(id, resolve);
      send({
        jsonrpc: "2.0",
        id,
        method: "elicitation/create",
        params: {
          mode: "form",
          sessionId,
          message: "请选择发布渠道",
          requestedSchema: {
            type: "object",
            title: "发布信息",
            properties: {
              channel: {
                type: "string",
                title: "渠道",
                oneOf: [
                  { const: "stable", title: "稳定版" },
                  { const: "beta", title: "测试版" },
                ],
              },
              urgent: { type: "boolean", title: "紧急" },
              tags: {
                type: "array",
                title: "标签",
                items: { type: "string", enum: ["a", "b"] },
              },
            },
            required: ["channel"],
          },
        },
      });
    });

  const requestPermission = (targetSessionId = sessionId) =>
    new Promise((resolve) => {
      const id = serverRequestId++;
      pendingResponses.set(id, resolve);
      send({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: {
          sessionId: targetSessionId,
          toolCall: { toolCallId: "tool-1", title: "rm -rf temp" },
          options: [
            {
              optionId: "allow_once",
              name: "允许一次",
              kind: "allow_once",
            },
            { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
          ],
        },
      });
    });

  socket.on("message", async (raw) => {
    const message = JSON.parse(raw.toString());

    if (message.id !== undefined && !message.method) {
      pendingResponses.get(message.id)?.(message.result);
      pendingResponses.delete(message.id);
      return;
    }

    switch (message.method) {
      case "initialize":
        respond(message.id, {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {
              image: false,
              audio: false,
              embeddedContext: false,
            },
            sessionCapabilities: { list: {} },
            _meta: { goose: {} },
          },
          // This mode emulates the goose engine's whole method set, so it must
          // report the goose identity: the capability gate enables every
          // goose-only surface only for the exact name "goose".
          agentInfo: { name: "goose", version: "1.0.0" },
          authMethods: [],
        });
        break;

      case "session/new":
        sessionSeq += 1;
        sessionId = `fake-new-${sessionSeq}`;
        socket.zoderSessionId = sessionId;
        sessionProvider = "zoder-deepseek";
        conversations.set(sessionId, {
          title: "新会话",
          cwd: message.params.cwd ?? "C:\\",
          parentId: null,
          messages: [],
        });
        respond(message.id, {
          sessionId,
          modes: modeState(),
          configOptions: configOptions(sessionProvider),
        });
        break;

      case "session/list":
        respond(message.id, {
          sessions: [...conversations.entries()].map(([id, conversation]) => ({
            sessionId: id,
            cwd: conversation.cwd,
            title: conversation.title,
            updatedAt: new Date().toISOString(),
            ...(conversation.parentId
              ? { _meta: { parentSessionId: conversation.parentId } }
              : {}),
          })),
        });
        break;

      case "session/load": {
        sessionId = message.params.sessionId;
        socket.zoderSessionId = sessionId;
        const conversation = conversations.get(sessionId);
        for (const [index, entry] of (conversation?.messages ?? []).entries()) {
          notify({
            sessionUpdate:
              entry.role === "user"
                ? "user_message_chunk"
                : "agent_message_chunk",
            content: { type: "text", text: entry.text },
            _meta: {
              goose: { messageId: entry.id, created: entry.created ?? index + 1 },
            },
          });
        }
        respond(message.id, {});
        break;
      }

      case "session/fork": {
        const sourceId = message.params.sessionId;
        const keepThrough = message.params._meta?.keepThroughMessageId;
        const source = conversations.get(sourceId);
        const prefix = [];
        for (const entry of source?.messages ?? []) {
          prefix.push({ ...entry });
          if (entry.id === keepThrough) break;
        }
        forkSeq += 1;
        const forkId = `fork-${forkSeq}`;
        conversations.set(forkId, {
          title: `${source?.title ?? "会话"} (copy)`,
          cwd: message.params.cwd ?? source?.cwd ?? "C:\\",
          parentId: sourceId,
          messages: prefix,
        });
        respond(message.id, {
          sessionId: forkId,
          modes: modeState(),
          configOptions: configOptions(sessionProvider),
        });
        break;
      }

      case "session/prompt": {
        const text = message.params.prompt?.[0]?.text ?? "";
        if (text === "background-done") {
          const targetSessionId = sessionId;
          const conversation = conversations.get(targetSessionId);
          if (conversation) conversation.title = text.slice(0, 30);
          notifyTo(targetSessionId, {
            sessionUpdate: "session_info_update",
            _meta: { goose: { activeRunId: "run-background" } },
          });
          setTimeout(() => {
            try {
              notifyTo(targetSessionId, {
                sessionUpdate: "session_info_update",
                _meta: { goose: { activeRunId: null } },
              });
              respond(message.id, {
                stopReason: "end_turn",
                _meta: { goose: { promptMessageId: `bg-${targetSessionId}` } },
              });
            } catch {
              // The page may have closed before the run finished.
            }
          }, 2000);
          break;
        }
        if (text === "background-error") {
          const targetSessionId = sessionId;
          notifyTo(targetSessionId, {
            sessionUpdate: "session_info_update",
            _meta: { goose: { activeRunId: "run-background-error" } },
          });
          setTimeout(() => {
            try {
              notifyTo(targetSessionId, {
                sessionUpdate: "session_info_update",
                _meta: { goose: { activeRunId: null } },
              });
              send({
                jsonrpc: "2.0",
                id: message.id,
                error: { code: -32000, message: "provider failed" },
              });
            } catch {
              // The page may have closed before the run finished.
            }
          }, 2000);
          break;
        }
        if (text === "background-cancel") {
          const targetSessionId = sessionId;
          notifyTo(targetSessionId, {
            sessionUpdate: "session_info_update",
            _meta: { goose: { activeRunId: "run-background-cancel" } },
          });
          setTimeout(() => {
            void requestPermission(targetSessionId);
          }, 1000);
          setTimeout(() => {
            try {
              notifyTo(targetSessionId, {
                sessionUpdate: "session_info_update",
                _meta: { goose: { activeRunId: null } },
              });
              respond(message.id, { stopReason: "end_turn" });
            } catch {
              // The page may have closed before the run finished.
            }
          }, 4000);
          break;
        }
        if (text.includes("background")) {
          await requestPermission("fake-session-1");
        }
        if (text === "child-permission") {
          // A delegated child session asks the parent for approval (P3 T046):
          // the target session is not the active one, so the UI must bubble it
          // with the child thread name.
          const targetSessionId = sessionId;
          const answer = await requestPermission("child-session");
          notifyTo(targetSessionId, {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: `child ${answer?.outcome?.outcome ?? "cancelled"}`,
            },
          });
          respond(message.id, { stopReason: "end_turn" });
          break;
        }
        if (text === "hold") {
          heldPromptId = message.id;
          notify({
            sessionUpdate: "session_info_update",
            _meta: { goose: { activeRunId: "run-1" } },
          });
          break;
        }
        const conversation = conversations.get(sessionId);
        if (conversation && conversation.title === "新会话" && text) {
          conversation.title = text.slice(0, 30);
        }
        messageSeq += 1;
        const userId = `u-${messageSeq}`;
        const created = messageSeq;
        conversation?.messages.push({
          id: userId,
          role: "user",
          text,
          created,
        });
        messageSeq += 1;
        const replyId = `a-${messageSeq}`;
        const replyMeta = { goose: { messageId: replyId, created } };
        notify({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "你好" },
          _meta: replyMeta,
        });
        notify({
          sessionUpdate: "usage_update",
          used: text.includes("上下文临界") ? 110000 : 3816,
          size: 131072,
        });
        send({
          jsonrpc: "2.0",
          method: "_goose/unstable/session/update",
          params: {
            sessionId,
            update: {
              sessionUpdate: "message_usage",
              messageId: replyId,
              usage: {
                inputTokens: 1200,
                outputTokens: 340,
                totalTokens: 1540,
                cacheReadTokens: 1000,
                cost: 0.0042,
                costSource: "estimated",
                elapsedMs: 4200,
                timeToFirstTokenMs: 267,
                isCompaction: false,
              },
            },
          },
        });
        notify({
          sessionUpdate: "tool_call",
          toolCallId: "tool-1",
          title: "shell",
          status: "pending",
        });
        notify({
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-1",
          status: "completed",
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: text.includes("serve")
                  ? "Server running at http://localhost:5173/"
                  : "ok",
              },
            },
            {
              type: "diff",
              path: "src/a.ts",
              oldText: "a",
              newText: "b",
            },
          ],
        });

        if (text.includes("danger")) {
          await requestPermission();
        }

        if (text.includes("ask")) {
          const answer = await requestElicitation();
          notify({
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: `收到 ${answer?.action} ${JSON.stringify(answer?.content ?? {})}`,
            },
            _meta: replyMeta,
          });
        }

        notify({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "完成" },
          _meta: replyMeta,
        });
        conversation?.messages.push({
          id: replyId,
          role: "assistant",
          text: "你好完成",
          created,
        });
        respond(message.id, {
          stopReason: "end_turn",
          usage: { totalTokens: 10, inputTokens: 8, outputTokens: 2 },
          _meta: { goose: { promptMessageId: userId } },
        });
        break;
      }

      case "session/cancel":
        if (message.params?.sessionId === "child-session") {
          // Cascade stop from the parent reaches a delegated child session.
          // With pooled multi-runtime connections, the child session lives on
          // its own backend connection; surface the stop notice on every open
          // session connection so the parent view observes the cascade.
          for (const client of wss?.clients ?? []) {
            const targetSessionId = client.zoderSessionId;
            if (!targetSessionId || client.readyState !== WebSocket.OPEN) continue;
            client.send(
              JSON.stringify({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: targetSessionId,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "child cancelled" },
                  },
                },
              }),
            );
          }
        }
        if (heldPromptId !== null) {
          respond(heldPromptId, { stopReason: "cancelled" });
          heldPromptId = null;
        }
        respond(message.id, {});
        break;

      case "_goose/unstable/session/rename": {
        const target = conversations.get(message.params.sessionId);
        if (target) target.title = message.params.title;
        respond(message.id, {});
        break;
      }

      case "_goose/unstable/tools/list":
        respond(message.id, {
          tools: [
            {
              name: "developer__shell",
              description: "Run a command",
              parameters: ["command"],
              permission: "ask_before",
              inputSchema: {},
            },
            {
              name: "developer__tree",
              description: "List files",
              parameters: [],
              permission: "always_allow",
              inputSchema: {},
            },
          ],
        });
        break;

      case "_goose/unstable/tools/permissions/set":
        respond(message.id, {});
        break;

      case "_goose/unstable/context/report":
        respond(message.id, {
          model: {
            provider: "zoder-deepseek",
            modelName: "fake-1",
            contextLimit: 128000,
          },
          totalTokens: 1200,
          segments: [
            {
              category: "system_prompt",
              label: "System prompt",
              tokenCount: 1000,
            },
            {
              category: "messages",
              label: "Messages",
              tokenCount: 200,
              parts: [{ label: "#1", tokenCount: 200 }],
            },
          ],
          providerManagesContext: false,
          autoCompactionPending: true,
        });
        break;

      case "_goose/unstable/session/steer": {
        const steerText = message.params.prompt?.[0]?.text ?? "";
        respond(message.id, {
          runId: message.params.expectedRunId,
          messageId: "steer-1",
        });
        notify({
          sessionUpdate: "session_info_update",
          _meta: {
            goose: {
              queuedSteer: {
                messageId: "steer-1",
                runId: message.params.expectedRunId,
              },
            },
          },
        });
        notify({
          sessionUpdate: "user_message_chunk",
          messageId: "steer-1",
          content: { type: "text", text: steerText },
        });
        if (heldPromptId !== null) {
          const id = heldPromptId;
          heldPromptId = null;
          notify({
            sessionUpdate: "session_info_update",
            _meta: { goose: { activeRunId: null } },
          });
          notify({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "完成" },
          });
          respond(id, { stopReason: "end_turn" });
        }
        break;
      }

      case "session/set_mode":
      case "session/set_config_option": {
        if (message.params.configId === "provider") {
          sessionProvider = message.params.value;
        }
        const options = configOptions(sessionProvider);
        notify({
          sessionUpdate: "config_option_update",
          configOptions: options,
        });
        respond(message.id, { configOptions: options });
        break;
      }

      default:
        respond(message.id, {});
    }
  });
}

/**
 * `--stdio`: the smallest third-party ACP agent the UI has to accept (EB T024).
 *
 * NDJSON on stdin/stdout, one JSON object per line — the shape the Rust bridge
 * relays frame by frame (EB T003/T004). Deliberately non-goose: no `goose`
 * agent name, no `session/list`/`session/delete`, no `_goose/unstable/*`
 * methods, so every goose-only surface must stay off and every probe answering
 * `-32601` must be tolerated.
 */
function runStdioAgent() {
  const log = (line) => process.stderr.write(`[fake-stdio] ${line}\n`);
  const write = (message) =>
    process.stdout.write(`${JSON.stringify(message)}\n`);
  const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
  const fail = (id, message) =>
    write({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message },
    });

  let sessionSeq = 0;
  let buffered = "";

  function handle(message) {
    if (!message || typeof message.method !== "string") {
      // Responses to server-initiated requests: this agent sends none.
      return;
    }
    const { id, method, params } = message;
    const isRequest = id !== undefined && id !== null;
    const reply = (result) => {
      if (isRequest) respond(id, result);
    };

    switch (method) {
      case "initialize":
        reply({
          protocolVersion: 1,
          agentCapabilities: { loadSession: false },
          agentInfo: { name: "fake-stdio-agent", version: "1.0.0" },
          authMethods: [],
        });
        return;

      case "session/new": {
        sessionSeq += 1;
        reply({
          sessionId: `fake-stdio-${sessionSeq}`,
          modes: modeState(),
          configOptions: configOptions(),
        });
        return;
      }

      case "session/prompt": {
        const sessionId = params?.sessionId ?? `fake-stdio-${sessionSeq}`;
        const text = params?.prompt?.[0]?.text ?? "";
        const notify = (update) =>
          write({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId, update },
          });
        notify({
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text },
        });
        notify({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `${text}完成` },
        });
        reply({ stopReason: "end_turn" });
        return;
      }

      case "session/cancel":
        reply({});
        return;

      default:
        log(`unsupported ${method}`);
        if (isRequest) fail(id, "Method not found");
    }
  }

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffered += chunk;
    let newline = buffered.indexOf("\n");
    while (newline >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      newline = buffered.indexOf("\n");
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        log(`dropped a non-JSON line: ${line.slice(0, 120)}`);
        continue;
      }
      handle(message);
    }
  });
  process.stdin.on("end", () => process.exit(0));
  log("ready");
}

const DISCONNECT_PROMPT = "disconnect";

/** Control keyword: a prompt that must kill the child, not reach it. */
function isDisconnectPrompt(frame) {
  try {
    const message = JSON.parse(frame);
    return (
      message?.method === "session/prompt" &&
      message?.params?.prompt?.[0]?.text === DISCONNECT_PROMPT
    );
  } catch {
    return false;
  }
}

/**
 * `--bridge-stdio <port>`: the WS shape the desktop bridge exposes, backed by a
 * real `--stdio` child instead of an in-process fake. One child per connected
 * client; a reconnect spawns a fresh one (the retry path), and a child exit
 * closes the socket (the disconnect the UI has to surface).
 */
function startBridge(port) {
  const log = (line) => process.stderr.write(`[bridge] ${line}\n`);
  const bridgeServer = createServer(servePair);
  const bridgeWss = new WebSocketServer({ server: bridgeServer, path: "/acp" });

  bridgeWss.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "", `http://127.0.0.1:${port}`);
    if (url.searchParams.get("token") !== "test-token") {
      socket.close();
      return;
    }

    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), "--stdio"],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    log(`child ${child.pid} attached`);

    let buffered = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffered += chunk;
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
        if (line && socket.readyState === WebSocket.OPEN) socket.send(line);
      }
    });
    // The child may be killed mid-frame; a failed write is not an error here.
    child.stdin.on("error", () => {});
    child.on("exit", (code, signal) => {
      log(`child ${child.pid} exited (${code ?? signal})`);
      socket.close();
    });

    socket.on("message", (raw) => {
      const frame = raw.toString();
      if (isDisconnectPrompt(frame)) {
        log("disconnect prompt: killing the child");
        child.kill();
        return;
      }
      if (!child.stdin.destroyed) child.stdin.write(`${frame}\n`);
    });
    socket.on("close", () => {
      if (child.exitCode === null && !child.killed) child.kill();
    });
  });

  bridgeServer.listen(port);
  log(`listening on ${port}`);
}

const [mode, ...modeArgs] = process.argv.slice(2);

// One process, one mode: only the default branch builds the in-process fake.
if (mode === "--terminal") {
  // Terminal-hosted stand-in: raw ANSI output, echoes stdin lines, exits on EOF.
  process.stdout.write("\x1b[32mTerminal agent ready\x1b[0m\r\n> ");
  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\r")) >= 0 || (newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      process.stdout.write(`echo:${line}\r\n> `);
      if (line.trim() === "exit") process.exit(0);
    }
  });
  process.stdin.on("end", () => process.exit(0));
} else if (mode === "--stdio") {
  runStdioAgent();
} else if (mode === "--bridge-stdio") {
  startBridge(Number(modeArgs[0] ?? BRIDGE_PORT));
} else {
  startDefaultServer();
}
