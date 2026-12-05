import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
    enabled: true,
    configKey: "todo",
  },
];

describe("ExtensionChip", () => {
  afterEach(cleanup);

  it("lists enabled extensions and opens management", () => {
    const onManage = vi.fn();
    render(<ExtensionChip extensions={entries} onManage={onManage} />);

    fireEvent.click(screen.getByRole("button", { name: "已启用扩展" }));
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    expect(screen.getByText("Todo")).toBeInTheDocument();

    fireEvent.click(screen.getByText("管理扩展"));
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it("opens management from an extension row", () => {
    const onManage = vi.fn();
    render(<ExtensionChip extensions={entries} onManage={onManage} />);

    fireEvent.click(screen.getByRole("button", { name: "已启用扩展" }));
    fireEvent.click(screen.getByText("GitHub"));

    expect(onManage).toHaveBeenCalledTimes(1);
  });
});
