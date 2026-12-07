import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HandoffBar } from "./HandoffBar";
import type { CommandHandoff } from "./CommandPalette";

const items: CommandHandoff[] = [
  { label: "导出为 HTML", commandId: "session.exportHtml" },
  { label: "Switch to English", commandId: "language.en" },
];

afterEach(cleanup);

describe("HandoffBar", () => {
  it("renders the source and handoff buttons", () => {
    render(
      <HandoffBar
        sourceTitle="导出当前会话"
        items={items}
        onRun={() => {}}
        onDismiss={() => {}}
      />,
    );

    expect(screen.getByText("已完成：导出当前会话")).toBeInTheDocument();
    expect(screen.getByText("接下来")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导出为 HTML" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch to English" })).toBeInTheDocument();
  });

  it("runs the selected handoff", () => {
    const onRun = vi.fn();
    render(
      <HandoffBar
        sourceTitle="导出当前会话"
        items={items}
        onRun={onRun}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "导出为 HTML" }));

    expect(onRun).toHaveBeenCalledWith(items[0]);
  });

  it("dismisses the bar", () => {
    const onDismiss = vi.fn();
    render(
      <HandoffBar
        sourceTitle="导出当前会话"
        items={items}
        onRun={() => {}}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders nothing without handoffs", () => {
    const { container } = render(
      <HandoffBar
        sourceTitle="导出当前会话"
        items={[]}
        onRun={() => {}}
        onDismiss={() => {}}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
