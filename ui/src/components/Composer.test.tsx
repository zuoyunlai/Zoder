import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { setLanguage } from "../i18n";
import type { PromptAttachment } from "../attachments";
import { Composer } from "./Composer";

function Harness({
  onSend,
  streaming = false,
}: {
  onSend: (text: string, attachments: PromptAttachment[]) => void;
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
  { name: "compact", description: "Compact the conversation history" },
  { name: "prompts", description: "List available prompts" },
  { name: "prompt", description: "Execute a prompt", inputHint: "名称" },
];

function SlashHarness({
  onSend,
}: {
  onSend: (text: string, attachments: PromptAttachment[]) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={false}
      value={value}
      commands={commands}
      lastMessage="上一条问题"
      onChange={setValue}
      onSend={onSend}
      onCancel={() => {}}
    />
  );
}

describe("Composer", () => {
  afterEach(() => {
    cleanup();
    setLanguage("zh");
  });

  it("sends trimmed text on Enter and clears the box", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: " 你好 " } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onSend).toHaveBeenCalledWith("你好", []);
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

  it("shows the argument hint for a command", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "/prompt" } });

    expect(screen.getByText("名称")).toBeInTheDocument();
  });

  it("recalls the last message with ArrowUp on an empty box", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.keyDown(composer, { key: "ArrowUp" });

    expect(composer).toHaveValue("上一条问题");
  });

  it("does not recall history when the box already has text", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "新内容" } });
    fireEvent.keyDown(composer, { key: "ArrowUp" });

    expect(composer).toHaveValue("新内容");
  });

  it("localizes builtin command descriptions", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "/" } });

    expect(screen.getByText("压缩会话历史")).toBeInTheDocument();
    expect(
      screen.getByText("列出可用提示词，可按扩展过滤"),
    ).toBeInTheDocument();

    act(() => setLanguage("en"));
    expect(
      screen.getByText("Compact the conversation history"),
    ).toBeInTheDocument();
    expect(screen.queryByText("压缩会话历史")).not.toBeInTheDocument();
  });

  it("attaches a text file and sends it with the message", async () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    fireEvent.change(screen.getByPlaceholderText("输入消息，Enter 发送"), {
      target: { value: "看看" },
    });

    fireEvent.change(screen.getByTestId("composer-file-input"), {
      target: {
        files: [new File(["# hi"], "notes.md", { type: "text/markdown" })],
      },
    });
    expect(await screen.findByText("notes.md")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith("看看", [
        expect.objectContaining({
          name: "notes.md",
          kind: "text",
          text: "# hi",
        }),
      ]),
    );
  });

  it("sends attachments without any text", async () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    fireEvent.change(screen.getByTestId("composer-file-input"), {
      target: {
        files: [new File(["# hi"], "notes.md", { type: "text/markdown" })],
      },
    });
    await screen.findByText("notes.md");
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith("", [
        expect.objectContaining({ name: "notes.md" }),
      ]),
    );
  });

  it("reports unsupported attachments and keeps them out of the message", async () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    fireEvent.change(screen.getByTestId("composer-file-input"), {
      target: { files: [new File(["x"], "tool.exe", { type: "" })] },
    });

    expect(
      await screen.findByText("仅支持图片和文本文件"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).not.toHaveBeenCalled();
  });
});
