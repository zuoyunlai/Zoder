import { WebSocketServer } from "ws";

const PORT = 4399;
const wss = new WebSocketServer({ port: PORT, path: "/acp" });

let serverRequestId = 1000;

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

wss.on("connection", (socket, request) => {
  const url = new URL(request.url ?? "", `http://127.0.0.1:${PORT}`);
  if (url.searchParams.get("token") !== "test-token") {
    socket.close();
    return;
  }

  let sessionId = null;
  let sessionProvider = "zoder-deepseek";
  let heldPromptId = null;
  const pendingResponses = new Map();

  const send = (message) => socket.send(JSON.stringify(message));
  const respond = (id, result) =>
    send({ jsonrpc: "2.0", id, result });
  const notify = (update) =>
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update },
    });
  const requestPermission = () =>
    new Promise((resolve) => {
      const id = serverRequestId++;
      pendingResponses.set(id, resolve);
      send({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: {
          sessionId,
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
          },
          agentInfo: { name: "fake-agent", version: "1.0.0" },
          authMethods: [],
        });
        break;

      case "session/new":
        sessionId = `fake-${Date.now()}`;
        sessionProvider = "zoder-deepseek";
        respond(message.id, {
          sessionId,
          modes: modeState(),
          configOptions: configOptions(sessionProvider),
        });
        break;

      case "session/list":
        respond(message.id, {
          sessions: [
            {
              sessionId: "fake-session-1",
              cwd: "C:\\",
              title: "Fake 会话",
              updatedAt: new Date().toISOString(),
            },
          ],
        });
        break;

      case "session/load":
        sessionId = message.params.sessionId;
        notify({
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "历史问题" },
        });
        notify({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "历史回答" },
        });
        respond(message.id, {});
        break;

      case "session/prompt": {
        const text = message.params.prompt?.[0]?.text ?? "";
        if (text === "hold") {
          heldPromptId = message.id;
          notify({
            sessionUpdate: "session_info_update",
            _meta: { goose: { activeRunId: "run-1" } },
          });
          break;
        }
        notify({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "你好" },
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
            { type: "content", content: { type: "text", text: "ok" } },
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

        notify({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "完成" },
        });
        respond(message.id, {
          stopReason: "end_turn",
          usage: { totalTokens: 10, inputTokens: 8, outputTokens: 2 },
        });
        break;
      }

      case "session/cancel":
        if (heldPromptId !== null) {
          respond(heldPromptId, { stopReason: "cancelled" });
          heldPromptId = null;
        }
        respond(message.id, {});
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
});
