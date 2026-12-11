import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

import { WorkspaceChip } from "./WorkspaceChip";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";

function renderChip(onSelect = vi.fn()) {
  render(
    <ShortcutProvider commands={[]}>
      <WorkspaceChip workspace="C:/proj" recent={[]} onSelect={onSelect} />
    </ShortcutProvider>,
  );
  return { onSelect };
}

describe("WorkspaceChip", () => {
  afterEach(() => {
    cleanup();
    invokeMock.mockReset();
  });

  it("copies the current workspace path", async () => {
    invokeMock.mockResolvedValue([]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderChip();

    fireEvent.click(screen.getByRole("button", { name: "切换工作区" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "复制路径" })[0],
    );

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("C:/proj"));
  });

  it("copies a worktree path without switching", async () => {
    invokeMock.mockResolvedValue(["D:/proj/wt"]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { onSelect } = renderChip();

    fireEvent.click(screen.getByRole("button", { name: "切换工作区" }));
    expect(await screen.findByText("wt")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: "复制路径" });
    fireEvent.click(buttons[buttons.length - 1]);

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("D:/proj/wt"),
    );
    expect(onSelect).not.toHaveBeenCalled();
  });
});
