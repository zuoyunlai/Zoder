import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildContinuationSeed } from "../continuation";
import { ContinuationPreview } from "./ContinuationPreview";

afterEach(cleanup);

const target = {
  backendId: "codex",
  name: "Codex",
  kind: "chat" as const,
  nativeResume: false,
  importable: true,
};
const seed = buildContinuationSeed({
  sourceKind: "terminal",
  terminalRaw: "\u001b[31mPrompt> ok\u001b[0m",
});

describe("ContinuationPreview (T054)", () => {
  it("shows lossy preview and confirms", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ContinuationPreview
        seed={seed}
        sourceLabel="CLI"
        target={target}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole("dialog", { name: "有损续接预览" })).toBeTruthy();
    expect(screen.getByText(/原会话 CLI 会保留/)).toBeTruthy();
    expect(screen.getByLabelText("续接种子预览").textContent).toContain("Prompt> ok");
    expect(screen.getByLabelText("续接种子预览").textContent).not.toContain("\u001b[");
    fireEvent.click(screen.getByRole("button", { name: "确认继续（有损）" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("disables confirm and explains why for unsupported targets", () => {
    render(
      <ContinuationPreview
        seed={seed}
        sourceLabel="CLI"
        target={{ ...target, importable: false }}
        unsupportedReason="目标后端不支持原生续接或导入，无法继续"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "确认继续（有损）" })).toBeDisabled();
    expect(screen.getByRole("alert").textContent).toContain("不支持原生续接或导入");
  });

  it("lets the user pick among multiple continuation targets", () => {
    const onTargetChange = vi.fn();
    const terminalTarget = {
      backendId: "cli",
      name: "CLI",
      kind: "terminal" as const,
      nativeResume: false,
      importable: true,
    };
    render(
      <ContinuationPreview
        seed={seed}
        sourceLabel="CLI"
        target={target}
        targets={[target, terminalTarget]}
        onTargetChange={onTargetChange}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    const select = screen.getByLabelText("目标后端") as HTMLSelectElement;
    expect(select.value).toBe("chat:codex");
    fireEvent.change(select, { target: { value: "terminal:cli" } });
    expect(onTargetChange).toHaveBeenCalledWith(terminalTarget);
  });
});
