import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const isTauri = vi.fn(() => true);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => isTauri(),
}));

import { publishLocalEvent } from "./localEvents";

describe("local events", () => {
  afterEach(() => {
    invoke.mockReset();
    isTauri.mockReturnValue(true);
  });

  beforeEach(() => {
    invoke.mockResolvedValue(undefined);
  });

  it("publishes a compact event through Tauri", () => {
    publishLocalEvent("tool.start", "s1", { name: "shell" });

    expect(invoke).toHaveBeenCalledWith("local_control_publish", {
      sessionId: "s1",
      kind: "tool.start",
      data: { name: "shell" },
    });
  });

  it("does nothing outside the desktop app", () => {
    isTauri.mockReturnValue(false);
    publishLocalEvent("turn.end", "s1");
    expect(invoke).not.toHaveBeenCalled();
  });
});
