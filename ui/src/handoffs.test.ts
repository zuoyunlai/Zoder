import { describe, expect, it, vi } from "vitest";
import { resolveHandoff, type HandoffCommand } from "./handoffs";

const target: HandoffCommand = {
  id: "language.en",
  title: "Switch to English",
  run: vi.fn(),
  handoffs: [{ label: "切换到中文", commandId: "language.zh" }],
};

describe("resolveHandoff", () => {
  it("resolves a command by id", () => {
    expect(
      resolveHandoff({ label: "Switch to English", commandId: "language.en" }, [target]),
    ).toEqual({ command: target });
  });

  it("returns nothing when the command is missing", () => {
    expect(
      resolveHandoff({ label: "Missing", commandId: "missing" }, [target]),
    ).toEqual({});
  });

  it("resolves a prompt without sending by default", () => {
    expect(resolveHandoff({ label: "继续", prompt: "继续实现" }, [])).toEqual({
      prompt: "继续实现",
      send: false,
    });
  });

  it("resolves a prompt that should send", () => {
    expect(
      resolveHandoff({ label: "继续", prompt: "继续实现", send: true }, []),
    ).toEqual({ prompt: "继续实现", send: true });
  });

  it("returns nothing for a label-only handoff", () => {
    expect(resolveHandoff({ label: "仅提示" }, [])).toEqual({});
  });
});
