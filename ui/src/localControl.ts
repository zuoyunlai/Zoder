import type { SessionInfo } from "@agentclientprotocol/sdk";

export class LocalControlError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
    this.name = "LocalControlError";
  }
}

export interface LocalControlApi {
  listSessions(): SessionInfo[];
  openSession(id: string): Promise<void>;
  sendPrompt(sessionId: string | undefined, text: string): Promise<void>;
  answerPermission(sessionId: string, optionId: string): boolean;
  runSchedule(id: string): Promise<unknown>;
}

function paramsObject(params: unknown): Record<string, unknown> {
  if (params === null || params === undefined) return {};
  if (typeof params === "object" && !Array.isArray(params)) {
    return params as Record<string, unknown>;
  }
  throw new LocalControlError(-32602, "params must be an object");
}

function requireString(
  params: Record<string, unknown>,
  key: string,
): string {
  const value = params[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new LocalControlError(-32602, `${key} must be a non-empty string`);
  }
  return value;
}

export async function dispatchLocalControl(
  method: string,
  params: unknown,
  api: LocalControlApi,
): Promise<unknown> {
  switch (method) {
    case "session.list":
      return api.listSessions().map((session) => ({
        sessionId: session.sessionId,
        title: session.title,
        cwd: session.cwd,
        updatedAt: session.updatedAt,
      }));
    case "session.open": {
      const sessionId = requireString(paramsObject(params), "sessionId");
      await api.openSession(sessionId);
      return { sessionId };
    }
    case "prompt.send": {
      const input = paramsObject(params);
      const text = requireString(input, "text");
      const sessionId =
        input.sessionId === undefined
          ? undefined
          : requireString(input, "sessionId");
      await api.sendPrompt(sessionId, text);
      return { sessionId: sessionId ?? null };
    }
    case "permission.answer": {
      const input = paramsObject(params);
      const sessionId = requireString(input, "sessionId");
      const optionId = requireString(input, "optionId");
      if (!api.answerPermission(sessionId, optionId)) {
        throw new LocalControlError(-32000, "no pending permission for session");
      }
      return { answered: true };
    }
    case "schedule.run": {
      const id = requireString(paramsObject(params), "id");
      return api.runSchedule(id);
    }
    default:
      throw new LocalControlError(-32601, `unknown method: ${method}`);
  }
}
