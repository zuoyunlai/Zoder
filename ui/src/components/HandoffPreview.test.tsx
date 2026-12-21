import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HandoffPreview } from "./HandoffPreview";
import { buildHandoffSeed } from "../handoffSeed";

afterEach(cleanup);

describe("HandoffPreview", () => {
  it("shows a lossy seed preview and only confirms when the user clicks confirm", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const seed = buildHandoffSeed(
      [
        { kind: "user", id: "u1", text: "hello" },
        { kind: "thought", id: "t1", text: "secret reasoning" },
        { kind: "assistant", id: "a1", text: "world" },
      ],
      { sourceThreadId: "th-source", sourceTitle: "Source thread" },
    );
    render(
      <HandoffPreview
        seed={seed}
        sourceTitle="Source thread"
        targetBackendName="Codex"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole("dialog", { name: "跨后端接力预览" })).toBeTruthy();
    expect(screen.getByText(/有损：仅包含用户与助手文本/)).toBeTruthy();
    expect(screen.getByText(/目标后端：Codex/)).toBeTruthy();
    expect(screen.getByLabelText("接力种子预览").textContent).not.toContain("secret reasoning");
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认在新后端线程继续" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("lets the user pick among multiple handoff targets", () => {
    const onTargetChange = vi.fn();
    const seed = buildHandoffSeed([{ kind: "user", id: "u1", text: "hi" }], {
      sourceThreadId: "th-source",
      sourceTitle: "Source thread",
    });
    render(
      <HandoffPreview
        seed={seed}
        sourceTitle="Source thread"
        targetBackendName="Codex"
        targets={[
          { backendId: "codex", backendName: "Codex" },
          { backendId: "claude", backendName: "Claude" },
        ]}
        selectedTargetId="codex"
        onTargetChange={onTargetChange}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    const select = screen.getByLabelText("目标后端") as HTMLSelectElement;
    expect(select.value).toBe("codex");
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      "Codex",
      "Claude",
    ]);
    fireEvent.change(select, { target: { value: "claude" } });
    expect(onTargetChange).toHaveBeenCalledWith("claude");
  });
});
