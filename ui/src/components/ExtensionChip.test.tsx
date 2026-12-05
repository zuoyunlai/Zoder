import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ExtensionEntry } from "../extensions";
import { ExtensionChip } from "./ExtensionChip";

const entries: ExtensionEntry[] = [
  {
    extension: { type: "mcp", name: "github", display_name: "GitHub" },
    enabled: true,
    configKey: "github",
  },
  {
    extension: { type: "platform", name: "todo", display_name: "Todo" },
    enabled: false,
  },
];

describe("ExtensionChip", () => {
  afterEach(cleanup);

  it("lists extensions, filters them, and opens management", () => {
    const onManage = vi.fn();
    render(
      <ExtensionChip
        entries={entries}
        onToggle={() => {}}
        onManage={onManage}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "已启用扩展" }));
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    expect(screen.getByText("Todo")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("搜索扩展…"), {
      target: { value: "git" },
    });
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    expect(screen.queryByText("Todo")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("管理扩展"));
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it("toggles an enabled extension off", async () => {
    const onToggle = vi.fn().mockResolvedValue(undefined);
    render(
      <ExtensionChip entries={entries} onToggle={onToggle} onManage={() => {}} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "已启用扩展" }));
    fireEvent.click(screen.getByRole("switch", { name: "GitHub" }));

    await waitFor(() =>
      expect(onToggle).toHaveBeenCalledWith(entries[0], false),
    );
  });

  it("enables an available extension", async () => {
    const onToggle = vi.fn().mockResolvedValue(undefined);
    render(
      <ExtensionChip entries={entries} onToggle={onToggle} onManage={() => {}} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "已启用扩展" }));
    fireEvent.click(screen.getByRole("switch", { name: "Todo" }));

    await waitFor(() =>
      expect(onToggle).toHaveBeenCalledWith(entries[1], true),
    );
  });
});
