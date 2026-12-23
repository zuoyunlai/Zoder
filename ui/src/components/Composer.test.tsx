import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef, useState } from "react";
import { setLanguage } from "../i18n";
import { textAttachment, type PromptAttachment } from "../attachments";
import { Composer, type ComposerHandle, type MentionEntry } from "./Composer";
import { parseMarkdownSections } from "../markdownSections";
import { useAppStore } from "../state/store";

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

function ToolbarHarness({
  onSelectMode = () => {},
  onSelectModel = () => {},
  onSelectEffort = () => {},
  permission = false,
  provider = true,
}: {
  onSelectMode?: (id: string) => void;
  onSelectModel?: (value: string) => void;
  onSelectEffort?: (value: string) => void;
  permission?: boolean;
  provider?: boolean;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={false}
      value={value}
      onChange={setValue}
      onSend={() => {}}
      onCancel={() => {}}
      mode={{
        label: "自动",
        options: [
          { value: "auto", label: "自动" },
          { value: "approve", label: "审批" },
        ],
        onSelect: onSelectMode,
      }}
      model={{
        providerLabel: provider ? "zai-coding-cn" : "",
        modelLabel: "GLM-5.3-Flash",
        providers: provider ? [{ value: "zai", label: "zai-coding-cn" }] : [],
        models: [
          { value: "glm-flash", label: "GLM-5.3-Flash" },
          { value: "glm-4.6v", label: "GLM-4.6V" },
        ],
        onSelectProvider: () => {},
        onSelectModel,
        effort: {
          label: "Default",
          options: [
            { value: "default", label: "Default" },
            { value: "low", label: "Low" },
            { value: "high", label: "High" },
          ],
          onSelect: onSelectEffort,
        },
      }}
      menuActions={[
        {
          id: "compact",
          group: "command",
          icon: <span />,
          label: "压缩",
          hint: "compact",
          description: "压缩以上对话内容",
          onSelect: () => {},
        },
        ...(permission
          ? [
              {
                id: "permission",
                group: "command" as const,
                icon: <span />,
                label: "权限",
                hint: "permission",
                description: "切换权限预设",
              },
            ]
          : []),
      ]}
    />
  );
}

function StreamingHarness({
  onSend,
  onSteer,
}: {
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  onSteer: (text: string, attachments: PromptAttachment[]) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming
      queued={2}
      value={value}
      onChange={setValue}
      onSend={onSend}
      onSteer={onSteer}
      onCancel={() => {}}
    />
  );
}

function HistoryHarness() {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={false}
      value={value}
      onChange={setValue}
      onSend={() => {}}
      onCancel={() => {}}
      history={["一", "二"]}
    />
  );
}

function MentionHarness({
  searchMentions,
  attachMention,
  onSend,
  onOpenAttachment,
}: {
  searchMentions: (query: string) => Promise<MentionEntry[]>;
  attachMention?: (
    entry: MentionEntry,
  ) => Promise<PromptAttachment | null>;
  onSend?: (text: string, attachments: PromptAttachment[]) => void;
  onOpenAttachment?: (attachment: PromptAttachment) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={false}
      value={value}
      onChange={setValue}
      onSend={onSend ?? (() => {})}
      onCancel={() => {}}
      searchMentions={searchMentions}
      attachMention={attachMention}
      onOpenAttachment={onOpenAttachment}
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
  disabled = false,
  onSideChat,
}: {
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  disabled?: boolean;
  onSideChat?: (question?: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={false}
      value={value}
      commands={disabled ? [] : commands}
      commandsDisabled={disabled}
      onSideChat={onSideChat}
      lastMessage="上一条问题"
      onChange={setValue}
      onSend={onSend}
      onCancel={() => {}}
    />
  );
}

const localCommands = [
  { name: "help", description: "List available commands" },
  { name: "mode", description: "Switch the permission preset" },
  { name: "model", description: "Choose the model for this session" },
  { name: "new", description: "Start a new session" },
  { name: "compact", description: "Compact the conversation history" },
];

function LocalCommandHarness({
  onSend,
  onNewSession = () => {},
}: {
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  onNewSession?: () => void;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={false}
      value={value}
      onChange={setValue}
      onSend={onSend}
      onCancel={() => {}}
      onNewSession={onNewSession}
      commands={localCommands}
      mode={{
        label: "自动",
        options: [
          { value: "auto", label: "自动" },
          { value: "approve", label: "审批" },
        ],
        onSelect: () => {},
      }}
      model={{
        providerLabel: "zai-coding-cn",
        modelLabel: "GLM-5.3-Flash",
        providers: [{ value: "zai", label: "zai-coding-cn" }],
        models: [{ value: "glm-flash", label: "GLM-5.3-Flash" }],
        onSelectProvider: () => {},
        onSelectModel: () => {},
      }}
    />
  );
}

describe("Composer", () => {
  afterEach(() => {
    cleanup();
    setLanguage("zh");
    useAppStore.setState({ suggestion: null });
  });

  it("sends trimmed text on Enter and clears the box", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: " 你好 " } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onSend).toHaveBeenCalledWith("你好", []);
    expect(composer).toHaveValue("");
  });

  it("accepts a suggested question with Tab and dismisses it with Escape", () => {
    useAppStore.setState({ suggestion: "下一步做什么？" });
    render(<Harness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    expect(
      screen.getByTestId("next-question-suggestion"),
    ).toBeInTheDocument();

    fireEvent.keyDown(composer, { key: "Tab" });
    expect(composer).toHaveValue("下一步做什么？");
    expect(useAppStore.getState().suggestion).toBeNull();
    expect(
      screen.queryByTestId("next-question-suggestion"),
    ).not.toBeInTheDocument();

    fireEvent.change(composer, { target: { value: "" } });
    act(() => {
      useAppStore.setState({ suggestion: "另一个建议" });
    });
    fireEvent.keyDown(composer, { key: "Escape" });
    expect(useAppStore.getState().suggestion).toBeNull();
  });

  it("does not send while an IME composition is active", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "你好" } });
    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(composer).toHaveValue("你好");
  });

  it("queues text on Enter while streaming and offers steer", () => {
    const onSend = vi.fn();
    const onSteer = vi.fn();
    render(<StreamingHarness onSend={onSend} onSteer={onSteer} />);

    expect(screen.getByTestId("composer-queued")).toHaveTextContent(
      "已排队 2 条",
    );
    const composer = screen.getByPlaceholderText("输入消息，本轮结束后发送");

    fireEvent.change(composer, { target: { value: "排队消息" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("排队消息", []);
    expect(composer).toHaveValue("");

    fireEvent.change(composer, { target: { value: "插话内容" } });
    fireEvent.click(screen.getByTestId("composer-steer"));
    expect(onSteer).toHaveBeenCalledWith("插话内容", []);
    expect(composer).toHaveValue("");
  });

  it("advertises the stop key on the streaming stop button", () => {
    render(<Harness onSend={() => {}} streaming />);

    const stop = screen.getByRole("button", { name: "停止 (Escape)" });
    expect(stop).toHaveAttribute("title", "停止 (Escape)");
    expect(stop).toHaveAttribute("aria-label", "停止 (Escape)");
    expect(stop).toHaveAttribute("aria-keyshortcuts", "Escape");
  });

  it("inserts a newline on Shift+Enter instead of sending", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "第一行" } });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(composer).toHaveValue("第一行");
  });

  it("does not apply slash commands on Shift+Enter or during composition", () => {
    const onSend = vi.fn();
    render(<SlashHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/" } });
    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeInTheDocument();

    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    expect(composer).toHaveValue("/");

    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });
    expect(composer).toHaveValue("/");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("shows slash commands and applies the selected one", () => {
    const onSend = vi.fn();
    render(<SlashHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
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

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/re" } });

    expect(screen.getByText("/review")).toBeInTheDocument();
    expect(screen.queryByText("/compact")).not.toBeInTheDocument();
  });

  it("hides the slash menu once arguments are typed", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/review now" } });

    expect(
      screen.queryByRole("listbox", { name: "斜杠命令" }),
    ).not.toBeInTheDocument();
  });

  it("shows the argument hint for a command", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/prompt" } });

    expect(screen.getByText("名称")).toBeInTheDocument();
  });

  it("runs the new-session action instead of inserting /new", () => {
    const onSend = vi.fn();
    const onNewSession = vi.fn();
    render(
      <LocalCommandHarness onSend={onSend} onNewSession={onNewSession} />,
    );

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/new" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onNewSession).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
    expect(composer).toHaveValue("");
  });

  it("opens the model menu instead of inserting /model", () => {
    const onSend = vi.fn();
    render(<LocalCommandHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/model" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(screen.getByLabelText("搜索模型…")).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("opens the permission menu instead of inserting /mode", () => {
    const onSend = vi.fn();
    render(<LocalCommandHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/mode" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(screen.getByText("审批")).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("lists the available commands for /help without sending", () => {
    const onSend = vi.fn();
    render(<LocalCommandHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/help" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(screen.getByText(/\/compact/)).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("blocks an unknown slash command and keeps the input", () => {
    const onSend = vi.fn();
    render(<LocalCommandHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/nope" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("未知命令：/nope");
    expect(composer).toHaveValue("/nope");
  });

  it("sends a known command and path-like input unchanged", () => {
    const onSend = vi.fn();
    render(<LocalCommandHarness onSend={onSend} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/compact " } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("/compact", []);

    fireEvent.change(composer, { target: { value: "/etc/hosts" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("/etc/hosts", []);
  });

  it("opens the side chat for /side and passes the inline question", () => {
    const onSideChat = vi.fn();
    render(<SlashHarness onSend={() => {}} onSideChat={onSideChat} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/side" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSideChat).toHaveBeenCalledWith(undefined);

    fireEvent.change(composer, { target: { value: "/side 解释一下这个模块" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSideChat).toHaveBeenLastCalledWith("解释一下这个模块");
  });

  it("explains when slash completion is turned off", () => {
    render(<SlashHarness onSend={() => {}} disabled />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "/" } });

    expect(
      screen.queryByRole("listbox", { name: "斜杠命令" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "斜杠命令补全已关闭",
    );

    fireEvent.change(composer, { target: { value: "/review now" } });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("recalls the last message with ArrowUp on an empty box", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.keyDown(composer, { key: "ArrowUp" });

    expect(composer).toHaveValue("上一条问题");
  });

  it("does not recall history when the box already has text", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "新内容" } });
    fireEvent.keyDown(composer, { key: "ArrowUp" });

    expect(composer).toHaveValue("新内容");
  });

  it("localizes builtin command descriptions", () => {
    render(<SlashHarness onSend={() => {}} />);

    const composer = screen.getByPlaceholderText(/发送消息/);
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
    fireEvent.change(screen.getByPlaceholderText(/发送消息/), {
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

  it("opens the add menu with file and command actions", () => {
    render(<ToolbarHarness />);

    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(screen.getByText("文件")).toBeInTheDocument();
    expect(screen.getByText("压缩")).toBeInTheDocument();
    expect(screen.getByText("压缩以上对话内容")).toBeInTheDocument();
  });

  it("picks a model from the searchable model menu", () => {
    const onSelectModel = vi.fn();
    render(<ToolbarHarness onSelectModel={onSelectModel} />);

    fireEvent.click(screen.getByRole("button", { name: "模型" }));
    fireEvent.click(screen.getByText("模型", { selector: "span.text-sm" }));
    fireEvent.change(screen.getByLabelText("搜索模型…"), {
      target: { value: "4.6" },
    });
    fireEvent.click(screen.getByText("GLM-4.6V"));

    expect(onSelectModel).toHaveBeenCalledWith("glm-4.6v");
  });

  it("switches models for a backend that exposes no provider selector", () => {
    const onSelectModel = vi.fn();
    render(<ToolbarHarness onSelectModel={onSelectModel} provider={false} />);

    const trigger = screen.getByRole("button", { name: "模型" });
    expect(trigger).toHaveTextContent("GLM-5.3-Flash");
    expect(trigger).not.toHaveTextContent("/");
    fireEvent.click(trigger);
    expect(screen.queryByText("厂商")).toBeNull();
    fireEvent.click(screen.getByText("模型", { selector: "span.text-sm" }));
    fireEvent.click(screen.getByText("GLM-4.6V"));

    expect(onSelectModel).toHaveBeenCalledWith("glm-4.6v");
  });

  it("picks a reasoning effort from the model menu", () => {
    const onSelectEffort = vi.fn();
    render(<ToolbarHarness onSelectEffort={onSelectEffort} />);

    fireEvent.click(screen.getByRole("button", { name: "模型" }));
    fireEvent.click(screen.getByText("推理等级"));
    fireEvent.click(screen.getByText("Low"));

    expect(onSelectEffort).toHaveBeenCalledWith("low");
  });

  it("switches the permission preset from the add menu", () => {
    const onSelectMode = vi.fn();
    render(<ToolbarHarness onSelectMode={onSelectMode} permission />);

    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    fireEvent.click(screen.getByText("权限"));
    fireEvent.click(screen.getByText("审批"));

    expect(onSelectMode).toHaveBeenCalledWith("approve");
  });

  it("inserts a workspace file from the @ menu", async () => {
    const searchMentions = vi.fn(async (query: string) =>
      query
        ? [{ name: "Button.tsx", path: "src/Button.tsx", isDir: false }]
        : [
            { name: "src", path: "src", isDir: true },
            { name: "Button.tsx", path: "src/Button.tsx", isDir: false },
          ],
    );
    render(<MentionHarness searchMentions={searchMentions} />);
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@but" } });
    const item = await screen.findByText("Button.tsx");
    fireEvent.mouseDown(item);

    await waitFor(() => expect(composer).toHaveValue("@src/Button.tsx "));
  });

  it("attaches workspace file content chosen from the @ menu", async () => {
    const searchMentions = vi.fn(async () => [
      { name: "Button.tsx", path: "src/Button.tsx", isDir: false },
    ]);
    const attachMention = vi.fn(async () => ({
      id: "att-1",
      name: "src/Button.tsx",
      mimeType: "text/plain",
      kind: "text" as const,
      size: 4,
      text: "body",
    }));
    const onSend = vi.fn();
    render(
      <MentionHarness
        searchMentions={searchMentions}
        attachMention={attachMention}
        onSend={onSend}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@but" } });
    fireEvent.mouseDown(await screen.findByText("Button.tsx"));

    await waitFor(() => expect(composer).toHaveValue("@src/Button.tsx "));
    await waitFor(() =>
      expect(screen.getByText("src/Button.tsx")).toBeInTheDocument(),
    );

    fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith("@src/Button.tsx", [
        expect.objectContaining({ name: "src/Button.tsx" }),
      ]),
    );
  });

  it("inserts a symbol mention with its file and line", async () => {
    const attachMention = vi.fn(async () => null);
    const searchMentions = vi.fn(async () => [
      {
        name: "greet",
        path: "src/app.ts",
        isDir: false,
        kind: "symbol" as const,
        line: 12,
        symbolKind: "function",
      },
    ]);
    render(
      <MentionHarness
        searchMentions={searchMentions}
        attachMention={attachMention}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@gre" } });
    const greet = await screen.findByText("greet");
    expect(screen.getByText(/函数/)).toBeInTheDocument();
    fireEvent.mouseDown(greet);

    await waitFor(() => expect(composer).toHaveValue("@src/app.ts:12 "));
    expect(attachMention).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "symbol",
        path: "src/app.ts",
        line: 12,
      }),
    );
  });

  it("inserts a markdown section mention", async () => {
    const section = parseMarkdownSections("# Guide\n\n## Install\n\nsteps")[1];
    const attachMention = vi.fn(async () => null);
    const searchMentions = vi.fn(async () => [
      {
        name: "README.md › Install",
        path: "README.md",
        isDir: false,
        kind: "section" as const,
        line: 3,
        section,
      },
    ]);
    render(
      <MentionHarness
        searchMentions={searchMentions}
        attachMention={attachMention}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@README#Ins" } });
    const entry = await screen.findByText("README.md › Install");
    fireEvent.mouseDown(entry);

    await waitFor(() =>
      expect(composer).toHaveValue("@README.md#Install "),
    );
    expect(attachMention).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "section",
        path: "README.md",
        section: expect.objectContaining({ title: "Install", line: 3 }),
      }),
    );
  });

  it("explains when no markdown heading matches", async () => {
    const searchMentions = vi.fn(async () => []);
    render(
      <MentionHarness
        searchMentions={searchMentions}
        attachMention={vi.fn()}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@README#missing" } });

    expect(await screen.findByText("没有匹配的标题")).toBeInTheDocument();
  });

  it("inserts an agent mention without attaching a file", async () => {
    const attachMention = vi.fn(async () => null);
    const searchMentions = vi.fn(async () => [
      {
        name: "reviewer",
        path: "@reviewer",
        isDir: false,
        kind: "agent" as const,
        description: "代码审查",
        mention: "@reviewer",
      },
    ]);
    render(
      <MentionHarness
        searchMentions={searchMentions}
        attachMention={attachMention}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@rev" } });
    fireEvent.mouseDown(await screen.findByText("reviewer"));

    await waitFor(() => expect(composer).toHaveValue("@reviewer "));
    expect(attachMention).not.toHaveBeenCalled();
  });

  it("restores initial attachments and reports changes", async () => {
    const attachment = textAttachment({ name: "saved.txt", text: "saved" });
    const onAttachmentsChange = vi.fn();
    render(
      <Composer
        streaming={false}
        value=""
        initialAttachments={[attachment]}
        onAttachmentsChange={onAttachmentsChange}
        onChange={() => {}}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText("saved.txt")).toBeInTheDocument();
    await waitFor(() => expect(onAttachmentsChange).toHaveBeenCalled());
    const restored = onAttachmentsChange.mock.calls.at(-1)?.[0] as
      | PromptAttachment[]
      | undefined;
    expect(restored?.map((item) => item.name)).toEqual(["saved.txt"]);

    fireEvent.click(
      screen.getByRole("button", { name: "移除附件 saved.txt" }),
    );
    await waitFor(() => {
      const current = onAttachmentsChange.mock.calls.at(-1)?.[0] as
        | PromptAttachment[]
        | undefined;
      expect(current).toEqual([]);
    });
  });

  it("removes the last attachment on Backspace when the input is empty", async () => {
    const attachment: PromptAttachment = {
      id: "att-1",
      name: "src/Button.tsx",
      mimeType: "text/plain",
      kind: "text",
      size: 4,
      text: "body",
    };
    render(
      <MentionHarness
        searchMentions={async () => [
          { name: "Button.tsx", path: "src/Button.tsx", isDir: false },
        ]}
        attachMention={async () => attachment}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@but" } });
    fireEvent.mouseDown(await screen.findByText("Button.tsx"));
    await waitFor(() =>
      expect(screen.getByText("src/Button.tsx")).toBeInTheDocument(),
    );

    fireEvent.change(composer, { target: { value: "" } });
    fireEvent.keyDown(composer, { key: "Backspace" });

    await waitFor(() =>
      expect(screen.queryByText("src/Button.tsx")).not.toBeInTheDocument(),
    );
  });

  it("opens an attachment from its chip", async () => {
    const onOpenAttachment = vi.fn();
    const attachment: PromptAttachment = {
      id: "att-1",
      name: "src/Button.tsx",
      mimeType: "text/plain",
      kind: "text",
      size: 4,
      text: "body",
    };
    render(
      <MentionHarness
        searchMentions={async () => [
          { name: "Button.tsx", path: "src/Button.tsx", isDir: false },
        ]}
        attachMention={async () => attachment}
        onOpenAttachment={onOpenAttachment}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@but" } });
    fireEvent.mouseDown(await screen.findByText("Button.tsx"));
    await waitFor(() =>
      expect(screen.getByText("src/Button.tsx")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByText("src/Button.tsx"));
    expect(onOpenAttachment).toHaveBeenCalledWith(attachment);
  });

  it("shows an estimated token count on text attachment chips", async () => {
    const attachment: PromptAttachment = {
      id: "att-1",
      name: "src/Big.ts",
      mimeType: "text/plain",
      kind: "text",
      size: 40000,
      text: "a".repeat(40000),
    };
    render(
      <MentionHarness
        searchMentions={async () => [
          { name: "Big.ts", path: "src/Big.ts", isDir: false },
        ]}
        attachMention={async () => attachment}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@big" } });
    fireEvent.mouseDown(await screen.findByText("Big.ts"));

    await waitFor(() =>
      expect(screen.getByText(/10,000 tokens/)).toBeInTheDocument(),
    );
  });

  it("groups symbol mentions under their file", async () => {
    const attachMention = vi.fn(async () => null);
    const searchMentions = vi.fn(async () => [
      {
        name: "greet",
        path: "src/app.ts",
        isDir: false,
        kind: "symbol" as const,
        line: 1,
        symbolKind: "function",
      },
      {
        name: "Greeter",
        path: "src/app.ts",
        isDir: false,
        kind: "symbol" as const,
        line: 12,
        symbolKind: "class",
      },
    ]);
    render(
      <MentionHarness
        searchMentions={searchMentions}
        attachMention={attachMention}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@gre" } });

    await screen.findByText("greet");
    const groups = screen.getAllByTestId("mention-symbol-group");
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveTextContent("src/app.ts");
  });

  it("expands and collapses a directory attachment preview", async () => {
    const attachment: PromptAttachment = {
      id: "dir-1",
      name: "src/",
      mimeType: "text/plain",
      kind: "text",
      size: 40,
      text: "Directory: src\n[dir] components\nmain.ts",
    };
    render(
      <MentionHarness
        searchMentions={async () => [
          { name: "src", path: "src", isDir: true },
        ]}
        attachMention={async () => attachment}
      />,
    );
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@src" } });
    fireEvent.mouseDown((await screen.findAllByText("src"))[0]);

    const toggle = await screen.findByRole("button", {
      name: "预览目录 2 项",
    });
    expect(
      screen.queryByTestId("directory-preview"),
    ).not.toBeInTheDocument();

    fireEvent.click(toggle);
    const preview = screen.getByTestId("directory-preview");
    expect(preview).toHaveTextContent("[dir] components");
    expect(preview).toHaveTextContent("main.ts");

    fireEvent.click(screen.getByRole("button", { name: "收起目录预览" }));
    expect(
      screen.queryByTestId("directory-preview"),
    ).not.toBeInTheDocument();
  });

  it("cycles through sent messages with ArrowUp and ArrowDown", () => {
    render(<HistoryHarness />);
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.keyDown(composer, { key: "ArrowUp" });
    expect(composer).toHaveValue("二");
    fireEvent.keyDown(composer, { key: "ArrowUp" });
    expect(composer).toHaveValue("一");
    fireEvent.keyDown(composer, { key: "ArrowDown" });
    expect(composer).toHaveValue("二");
    fireEvent.keyDown(composer, { key: "ArrowDown" });
    expect(composer).toHaveValue("");
  });

  it("selects the first @ result with Enter", async () => {
    const searchMentions = vi.fn(async () => [
      { name: "README.md", path: "README.md", isDir: false },
    ]);
    render(<MentionHarness searchMentions={searchMentions} />);
    const composer = screen.getByPlaceholderText(/发送消息/);

    fireEvent.change(composer, { target: { value: "@rea" } });
    await waitFor(() =>
      expect(searchMentions).toHaveBeenCalledWith("rea"),
    );
    await screen.findAllByText("README.md");
    fireEvent.keyDown(composer, { key: "Enter" });

    await waitFor(() => expect(composer).toHaveValue("@README.md "));
  });

  it("accepts attachments added through its handle", () => {
    const ref = createRef<ComposerHandle>();
    render(
      <Composer
        ref={ref}
        streaming={false}
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    act(() => {
      ref.current?.addAttachments([
        textAttachment({ name: "a.txt:2", text: "two", path: "a.txt" }),
      ]);
    });

    expect(screen.getByText("a.txt:2")).toBeInTheDocument();
  });

  it("ignores attachments whose name is already present", () => {
    const ref = createRef<ComposerHandle>();
    render(
      <Composer
        ref={ref}
        streaming={false}
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    act(() => {
      ref.current?.addAttachments([
        textAttachment({ name: "a.txt", text: "first", path: "a.txt" }),
      ]);
    });
    act(() => {
      ref.current?.addAttachments([
        textAttachment({ name: "a.txt", text: "second", path: "a.txt" }),
        textAttachment({ name: "b.txt", text: "other", path: "b.txt" }),
      ]);
    });

    expect(screen.getAllByText("a.txt")).toHaveLength(1);
    expect(screen.getByText("b.txt")).toBeInTheDocument();
  });

  it("stops adding attachments past the limit", () => {
    const ref = createRef<ComposerHandle>();
    render(
      <Composer
        ref={ref}
        streaming={false}
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    act(() => {
      ref.current?.addAttachments(
        Array.from({ length: 21 }, (_, index) =>
          textAttachment({
            name: `file-${index}.txt`,
            text: "x",
            path: `file-${index}.txt`,
          }),
        ),
      );
    });

    expect(
      screen.getAllByRole("button", { name: /移除附件/ }),
    ).toHaveLength(20);
    expect(screen.getByRole("alert")).toHaveTextContent("附件最多 20 个");
  });

  it("renders the dictation icon before the send button", () => {
    const onToggle = vi.fn();
    render(
      <Composer
        streaming={false}
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onCancel={() => {}}
        dictation={{ recording: false, busy: false, message: null }}
        onToggleDictation={onToggle}
      />,
    );

    const dictation = screen.getByRole("button", { name: "语音输入" });
    const send = screen.getByRole("button", { name: "发送" });
    expect(
      dictation.compareDocumentPosition(send) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(dictation);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
