import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(
    async (_command: string, _args?: unknown): Promise<unknown> => undefined,
  ),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mocks.invoke(...(args as [string, unknown?])),
}));

import { BranchChip } from "./BranchChip";

describe("BranchChip", () => {
  afterEach(() => {
    cleanup();
    mocks.invoke.mockReset();
  });

  it("lists, filters, and switches branches", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "workspace_git_branches") {
        return { current: "main", branches: ["main", "feat/ui"] };
      }
      return undefined;
    });
    const onSwitched = vi.fn();
    render(
      <BranchChip
        workspace="G:/proj"
        branch="main"
        onSwitched={onSwitched}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "分支" }));
    expect((await screen.findAllByText("feat/ui")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("main")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText("搜索分支…"), {
      target: { value: "feat" },
    });
    expect(screen.getAllByText("main")).toHaveLength(1);

    fireEvent.click(screen.getByText("feat/ui"));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("workspace_git_checkout", {
        workspace: "G:/proj",
        branch: "feat/ui",
      }),
    );
    expect(onSwitched).toHaveBeenCalledWith("feat/ui");
  });
});
