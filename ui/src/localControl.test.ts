import { describe, expect, it, vi } from "vitest";
import { dispatchLocalControl, type LocalControlApi } from "./localControl";
import type { SessionInfo } from "@agentclientprotocol/sdk";

const sessions = [
  {
    sessionId: "s1",
    title: "One",
    cwd: "G:\\work",
    updatedAt: "2026-12-07T00:00:00Z",
  },
] as unknown as SessionInfo[];

function makeApi(overrides: Partial<LocalControlApi> = {}): LocalControlApi {
  return {
    listSessions: vi.fn(() => sessions),
    openSession: vi.fn(async () => {}),
    sendPrompt: vi.fn(async () => {}),
    answerPermission: vi.fn(() => true),
    runSchedule: vi.fn(async () => ({ runId: "r1" })),
    ...overrides,
  };
}

describe("dispatchLocalControl", () => {
  it("lists sessions with only the fields a CLI needs", async () => {
    const api = makeApi();

    const result = await dispatchLocalControl("session.list", null, api);

    expect(result).toEqual([
      {
        sessionId: "s1",
        title: "One",
        cwd: "G:\\work",
        updatedAt: "2026-12-07T00:00:00Z",
      },
    ]);
  });

  it("opens a session", async () => {
    const api = makeApi();

    const result = await dispatchLocalControl(
      "session.open",
      { sessionId: "s1" },
      api,
    );

    expect(api.openSession).toHaveBeenCalledWith("s1");
    expect(result).toEqual({ sessionId: "s1" });
  });

  it("sends a prompt to the requested session", async () => {
    const api = makeApi();

    await dispatchLocalControl(
      "prompt.send",
      { sessionId: "s1", text: "run the tests" },
      api,
    );

    expect(api.sendPrompt).toHaveBeenCalledWith("s1", "run the tests");
  });

  it("sends a prompt to the current session when none is named", async () => {
    const api = makeApi();

    await dispatchLocalControl("prompt.send", { text: "hello" }, api);

    expect(api.sendPrompt).toHaveBeenCalledWith(undefined, "hello");
  });

  it("answers a permission for a specific session", async () => {
    const api = makeApi();

    const result = await dispatchLocalControl(
      "permission.answer",
      { sessionId: "s1", optionId: "allow_once" },
      api,
    );

    expect(api.answerPermission).toHaveBeenCalledWith("s1", "allow_once");
    expect(result).toEqual({ answered: true });
  });

  it("reports when no permission is pending", async () => {
    const api = makeApi({ answerPermission: vi.fn(() => false) });

    await expect(
      dispatchLocalControl(
        "permission.answer",
        { sessionId: "s1", optionId: "allow_once" },
        api,
      ),
    ).rejects.toMatchObject({ code: -32000 });
  });

  it("runs a schedule", async () => {
    const api = makeApi();

    const result = await dispatchLocalControl(
      "schedule.run",
      { id: "job-1" },
      api,
    );

    expect(api.runSchedule).toHaveBeenCalledWith("job-1");
    expect(result).toEqual({ runId: "r1" });
  });

  it("rejects unknown methods", async () => {
    const api = makeApi();

    await expect(dispatchLocalControl("nope", null, api)).rejects.toMatchObject({
      code: -32601,
    });
  });

  it("rejects missing or malformed params", async () => {
    const api = makeApi();

    await expect(
      dispatchLocalControl("session.open", { sessionId: 1 }, api),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      dispatchLocalControl("prompt.send", { text: "   " }, api),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      dispatchLocalControl("permission.answer", null, api),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      dispatchLocalControl("schedule.run", { id: "" }, api),
    ).rejects.toMatchObject({ code: -32602 });
    expect(api.openSession).not.toHaveBeenCalled();
  });
});
