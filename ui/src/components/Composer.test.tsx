import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Composer } from "./Composer";

function Harness({
  onSend,
  streaming = false,
}: {
  onSend: (text: string) => void;
  streaming?: boolean;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={streaming}
      value={value}
      onChange={setValue}
      onSend={onSend}
      onCancel={() => {}}
    />
  );
}

const commands = [
  { name: "review", description: "审查当前改动" },
  { name: "compact", description: "压缩上下文" },
  { name: "prompts", description: "列出提示词" },
];

function SlashHarness({ onSend }: { onSend: (text: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={false}
      value={value}
      commands={commands}
      onChange={setValue}
      onSend={onSend}
      onCancel={() => {}}
    />
  );
}

describe("Composer", () => {
  afterEach(cleanup);

  it("sends trimmed text on Enter and clears the box", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: " 你好 " } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onSend).toHaveBeenCalledWith("你好");
    expect(composer).toHaveValue("");
  });

  it("does not send while an IME composition is active", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "你好" } });
    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(composer).toHaveValue("你好");
  });

  it("inserts a newline on Shift+Enter instead of sending", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "第一行" } });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(composer).toHaveValue("第一行");
  });

  it("shows slash commands and applies the selected one", () => {
    const onSend = vi.fn();
    render(<SlashHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "/" } });

    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeInTheDocument();
    expect(screen.getByText("/review")).toBeInTheDocument();
    expect(screen.getByText("/compact")).toBeInTheDocument();

    fireEvent.keyDown(composer, { key: "ArrowDown" });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(composer).toHaveValue("/compact ");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("filters slash commands by the typed prefix", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "/re" } });

    expect(screen.getByText("/review")).toBeInTheDocument();
    expect(screen.queryByText("/compact")).not.toBeInTheDocument();
  });

  it("hides the slash menu once arguments are typed", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "/review now" } });

    expect(
      screen.queryByRole("listbox", { name: "斜杠命令" }),
    ).not.toBeInTheDocument();
  });
});
