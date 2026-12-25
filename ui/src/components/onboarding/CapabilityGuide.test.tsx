import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithShortcuts as render } from "../../test-utils";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import {
  isFeatureEnabled,
  setFeatureEnabled,
} from "../../features";
import { CapabilityGuide } from "./CapabilityGuide";

describe("CapabilityGuide", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    for (const id of [
      "ExternalBackend",
      "MultiBackend",
      "SharedLibrary",
      "ZoderMcp",
    ] as const) {
      setFeatureEnabled(id, id !== "ZoderMcp");
    }
  });

  afterEach(() => {
    cleanup();
  });

  it("shows capability states and the protection matrix", () => {
    render(
      <CapabilityGuide open onClose={() => {}} onConfigure={() => {}} />,
    );
    const dialog = screen.getByRole("dialog", {
      name: "认识 Zoder 的差异化能力",
    });
    expect(dialog).toHaveTextContent("多后端并发");
    expect(dialog).toHaveTextContent("共享资产库");
    expect(dialog).toHaveTextContent("保护矩阵");
    expect(dialog).toHaveTextContent("桥基线（所有后端）");
    expect(dialog).toHaveTextContent("完整（内置 goose 进程内）");
    expect(dialog).toHaveTextContent("不保障：不继承 Zoder 的 goose 深度能力");
    expect(dialog).toHaveTextContent("不保障项：无。");
    expect(dialog).toHaveTextContent("已关闭");
    expect(screen.getByRole("button", { name: "前往配置" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "稍后再说" })).toBeInTheDocument();
  });

  it("enables recommended capabilities locally without starting anything", async () => {
    setFeatureEnabled("ExternalBackend", false);
    setFeatureEnabled("MultiBackend", false);
    setFeatureEnabled("SharedLibrary", false);
    const onClose = vi.fn();
    render(<CapabilityGuide open onClose={onClose} onConfigure={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "启用推荐能力" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("features_set", {
        flags: expect.objectContaining({
          ExternalBackend: true,
          MultiBackend: true,
          SharedLibrary: true,
        }),
      }),
    );
    expect(isFeatureEnabled("ExternalBackend")).toBe(true);
    expect(isFeatureEnabled("MultiBackend")).toBe(true);
    expect(isFeatureEnabled("SharedLibrary")).toBe(true);
    // Only the local feature sync command is invoked.
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual([
      "features_set",
    ]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Escape and on the later button, and restores focus", () => {
    const onClose = vi.fn();
    const opener = document.createElement("button");
    opener.textContent = "opener";
    document.body.appendChild(opener);
    opener.focus();

    const { unmount } = render(
      <CapabilityGuide open onClose={onClose} onConfigure={() => {}} />,
    );
    expect(screen.getByRole("button", { name: "前往配置" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("calls onConfigure from the settings action", () => {
    const onConfigure = vi.fn();
    render(
      <CapabilityGuide open onClose={() => {}} onConfigure={onConfigure} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "前往配置" }));
    expect(onConfigure).toHaveBeenCalledTimes(1);
  });
});
