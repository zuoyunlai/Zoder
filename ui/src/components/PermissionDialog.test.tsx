import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  
  screen,
  waitFor,
} from "@testing-library/react";
import { PermissionDialog } from "./PermissionDialog";

import { renderWithShortcuts as render } from "../test-utils";

const permission = {
  title: "shell · rm -rf temp",
  kind: "execute",
  details: '{\n  "command": "rm -rf temp"\n}',
  description: "Command policy: shared state (rule: git push)",
  options: [
    { optionId: "allow_once", name: "允许一次", kind: "allow_once" as const },
    { optionId: "reject_once", name: "拒绝", kind: "reject_once" as const },
  ],
};

describe("PermissionDialog", () => {
  afterEach(cleanup);

  it("returns the selected option", () => {
    const onAllow = vi.fn();
    render(
      <PermissionDialog
        permission={permission}
        onAllow={onAllow}
        onReject={() => {}}
      />,
    );

    expect(screen.getByText("shell · rm -rf temp")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    expect(onAllow).toHaveBeenCalledWith("allow_once");
  });

  it("rejects on Escape", () => {
    const onReject = vi.fn();
    render(
      <PermissionDialog
        permission={permission}
        onAllow={() => {}}
        onReject={onReject}
      />,
    );

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(onReject).toHaveBeenCalled();
  });

  it("shows the tool kind and parameters and focuses the allow option", () => {
    render(
      <PermissionDialog
        permission={permission}
        onAllow={() => {}}
        onReject={() => {}}
      />,
    );

    expect(screen.getByText("执行")).toBeInTheDocument();
    expect(screen.getByText(/"command"/)).toBeInTheDocument();
    expect(
      screen.getByText("Command policy: shared state (rule: git push)"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "允许一次" })).toHaveFocus();
  });

  it("copies the tool details", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <PermissionDialog
        permission={permission}
        onAllow={() => {}}
        onReject={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制详情" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(permission.details),
    );
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("shows the bridge policy warning for high-risk external requests", () => {
    render(
      <PermissionDialog
        permission={{
          ...permission,
          bridgeNotice: { reason: "destructive-command", matched: "rm" },
        }}
        onAllow={() => {}}
        onReject={() => {}}
      />,
    );
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent("桥层提示：该请求命中高危命令模式（rm）");
    expect(note).toHaveTextContent("外部后端不继承 Zoder 命令策略");
  });

  it("localizes raw option ids sent by the agent", () => {
    render(
      <PermissionDialog
        permission={{
          ...permission,
          options: [
            { optionId: "allow_once", name: "allow_once", kind: "allow_once" },
            { optionId: "allow_always", name: "allow_always", kind: "allow_always" },
            { optionId: "reject_once", name: "reject_once", kind: "reject_once" },
            { optionId: "reject_always", name: "reject_always", kind: "reject_always" },
          ],
        }}
        onAllow={() => {}}
        onReject={() => {}}
      />,
    );

    for (const label of ["允许一次", "始终允许", "本次拒绝", "始终拒绝"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
  });

  it("sends the reject option that was clicked", () => {
    const onAllow = vi.fn();
    const onReject = vi.fn();
    render(
      <PermissionDialog
        permission={{
          ...permission,
          options: [
            { optionId: "reject_once", name: "reject_once", kind: "reject_once" },
            { optionId: "reject_always", name: "reject_always", kind: "reject_always" },
          ],
        }}
        onAllow={onAllow}
        onReject={onReject}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "始终拒绝" }));

    expect(onAllow).toHaveBeenCalledWith("reject_always");
    expect(onReject).not.toHaveBeenCalled();
  });

  it("falls back to the localized tool label for an empty title", () => {
    render(
      <PermissionDialog
        permission={{ ...permission, title: "" }}
        onAllow={() => {}}
        onReject={() => {}}
      />,
    );

    expect(screen.getByText("工具调用")).toBeInTheDocument();
  });

  it("restores focus to the opener when it closes", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();

    const view = render(
      <PermissionDialog
        permission={permission}
        onAllow={() => {}}
        onReject={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "允许一次" })).toHaveFocus();
    view.unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
