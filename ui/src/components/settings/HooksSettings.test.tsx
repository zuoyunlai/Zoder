import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { useAppStore } from "../../state/store";
import { HooksSettings } from "./HooksSettings";

describe("HooksSettings", () => {
  beforeEach(() => {
    invoke.mockReset();
    useAppStore.setState({ workspace: "G:\\proj" });
    invoke.mockImplementation((command: string) => {
      if (command === "list_hooks") {
        return Promise.resolve([
          {
            source: "项目",
            event: "PreToolUse",
            matcher: "Bash",
            kind: "command",
            detail: "echo check",
          },
          {
            source: "用户",
            event: "SessionStart",
            kind: "prompt",
            detail: "say hi",
          },
        ]);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("lists hooks reported by the backend", async () => {
    render(<HooksSettings />);

    expect(await screen.findByText("PreToolUse")).toBeInTheDocument();
    expect(screen.getByText("SessionStart")).toBeInTheDocument();
    expect(screen.getByText("matcher: Bash")).toBeInTheDocument();
    expect(screen.getByText("echo check")).toBeInTheDocument();
    expect(screen.getByText("say hi")).toBeInTheDocument();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("list_hooks", {
        workspace: "G:\\proj",
      }),
    );
  });

  it("shows an empty state when no hooks are detected", async () => {
    invoke.mockImplementation((command: string) =>
      command === "list_hooks" ? Promise.resolve([]) : Promise.resolve(undefined),
    );

    render(<HooksSettings />);

    expect(
      await screen.findByText("当前工作区没有检测到 Claude hooks。"),
    ).toBeInTheDocument();
  });

  it("marks project hooks as not executed for untrusted workspaces", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "workspace_trust_status") {
        return Promise.resolve("untrusted");
      }
      if (command === "list_hooks") {
        return Promise.resolve([]);
      }
      return Promise.resolve(undefined);
    });

    render(<HooksSettings />);

    expect(
      await screen.findByText(
        "此工作区未受信任，项目 hooks 只展示、不会执行。",
      ),
    ).toBeInTheDocument();
  });
});
