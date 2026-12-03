import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatPane } from "./ChatPane";
import type { TranscriptItem } from "../acp/transcript";

const items: TranscriptItem[] = [
  { kind: "user", id: "1", text: "问题" },
  { kind: "assistant", id: "2", text: "回答" },
  {
    kind: "tool",
    id: "3",
    toolCallId: "t1",
    title: "shell",
    status: "completed",
    output: "ok",
  },
];

describe("ChatPane", () => {
  afterEach(cleanup);

  it("renders messages in order with tool status", () => {
    render(
      <ChatPane
        items={items}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText("问题")).toBeInTheDocument();
    expect(screen.getByText("回答")).toBeInTheDocument();
    expect(screen.getByText("shell")).toBeInTheDocument();
    expect(screen.getByText("已完成")).toBeInTheDocument();
  });

  it("sends on Enter and clears the composer", () => {
    const onSend = vi.fn();
    render(
      <ChatPane
        items={items}
        streaming={false}
        onSend={onSend}
        onCancel={() => {}}
      />,
    );

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "继续" } });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: false });

    expect(onSend).toHaveBeenCalledWith("继续");
    expect(composer).toHaveValue("");
  });

  it("offers a stop button while streaming", () => {
    const onCancel = vi.fn();
    render(
      <ChatPane
        items={items}
        streaming
        onSend={() => {}}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(onCancel).toHaveBeenCalled();
  });
});
