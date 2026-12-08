import type { SessionNotification, SessionUpdate } from "@agentclientprotocol/sdk";
import { connectAcp, type AcpConnection } from "./acp/connection";

export type SkillProbeVerdict =
  | "before-code"
  | "after-code"
  | "missed"
  | "timeout";

export interface ProbeProgress {
  loaded: boolean;
  firstCode: boolean;
}

interface ProbeToolCall {
  sessionUpdate?: string;
  kind?: string;
  rawInput?: Record<string, unknown>;
  _meta?: { goose?: { toolCall?: { toolName?: string } } };
}

function toolName(update: ProbeToolCall): string {
  return update._meta?.goose?.toolCall?.toolName ?? "";
}

function loadSkillName(update: SessionUpdate): string | null {
  const call = update as unknown as ProbeToolCall;
  if (call.sessionUpdate !== "tool_call") return null;
  const name = toolName(call);
  if (name !== "load_skill" && !name.endsWith("__load_skill")) return null;
  const skill = call.rawInput?.name;
  return typeof skill === "string" ? skill : null;
}

function isCodeTool(call: ProbeToolCall): boolean {
  const name = toolName(call).toLowerCase();
  if (call.kind === "edit") return true;
  if (/(^|__)(write|edit|apply_patch)$/.test(name)) return true;
  if (name.includes("write") || name.includes("edit") || name.includes("apply_patch")) {
    return true;
  }
  const command = call.rawInput?.command;
  return (
    name.includes("shell") &&
    typeof command === "string" &&
    command.includes(">")
  );
}

export function applyProbeUpdate(
  progress: ProbeProgress,
  update: SessionUpdate,
  skillName: string,
): ProbeProgress {
  const call = update as unknown as ProbeToolCall;
  if (call.sessionUpdate !== "tool_call") return progress;

  const loaded = loadSkillName(update);
  return {
    loaded: progress.loaded || loaded === skillName,
    firstCode: progress.firstCode || isCodeTool(call),
  };
}

export async function runSkillProbe(options: {
  acpUrl: string;
  ticket: string;
  cwd: string;
  prompt: string;
  skillName: string;
  timeoutMs: number;
  connect?: typeof connectAcp;
}): Promise<{ verdict: SkillProbeVerdict; loadedSkills: string[] }> {
  const connect = options.connect ?? connectAcp;
  const connection: AcpConnection = await connect({
    acpUrl: options.acpUrl,
    token: options.ticket,
  });

  let progress: ProbeProgress = { loaded: false, firstCode: false };
  const loadedSkills: string[] = [];
  let loadedBeforeCode = false;
  let sessionId = "";

  connection.onSessionUpdate((notification: SessionNotification) => {
    if (!sessionId || notification.sessionId !== sessionId) return;
    const name = loadSkillName(notification.update);
    if (name && !loadedSkills.includes(name)) loadedSkills.push(name);
    if (name === options.skillName && !progress.firstCode) {
      loadedBeforeCode = true;
    }
    progress = applyProbeUpdate(progress, notification.update, options.skillName);
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await connection.initialize();
    const created = await connection.newSession(options.cwd);
    sessionId = created.sessionId;

    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), options.timeoutMs);
    });
    const outcome = await Promise.race([
      connection
        .prompt(sessionId, options.prompt)
        .then(() => "done" as const),
      timeout,
    ]);
    if (timer) clearTimeout(timer);

    if (outcome === "timeout") {
      return { verdict: "timeout", loadedSkills };
    }
    if (!progress.loaded) {
      return { verdict: "missed", loadedSkills };
    }
    return {
      verdict: loadedBeforeCode ? "before-code" : "after-code",
      loadedSkills,
    };
  } finally {
    if (timer) clearTimeout(timer);
    connection.close();
  }
}
