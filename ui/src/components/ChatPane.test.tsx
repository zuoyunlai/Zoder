import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ComponentProps, type ReactElement } from "react";
import { ChatPane } from "./ChatPane";
import { useAppStore } from "../state/store";
import type { TranscriptItem } from "../acp/transcript";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";

function StatefulChatPane(
  props: Omit<ComponentProps<typeof ChatPane>, "draft" | "onDraftChange">,
) {
  const [draft, setDraft] = useState("");
  return (
    <ChatPane {...props} draft={draft} onDraftChange={setDraft} />
  );
}

/**
 * ChatPane contributes `chat.find` through `useShortcutScope`, which requires a
 * provider. `commands={[]}` is enough: the contribution carries its own metadata.
 */
function renderPane(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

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
    renderPane(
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

  it("subscribes to the store when rendered without items", () => {
    useAppStore.setState({
      items: [{ kind: "user", id: "store-1", text: "来自 store" }],
    });
    renderPane(
      <ChatPane streaming={false} onSend={() => {}} onCancel={() => {}} />,
    );

    expect(screen.getByText("来自 store")).toBeInTheDocument();
    useAppStore.setState({ items: [] });
  });

  it("shows a subagent run panel", () => {
    renderPane(
      <ChatPane
        items={[
          {
            kind: "tool",
            id: "item-1",
            toolCallId: "t1",
            title: "subagent · tasks",
            status: "in_progress",
            subagent: {
              state: "running",
              total: 1,
              running: 1,
              completed: 0,
              failed: 0,
              tasks: [{ id: "a", name: "scan", status: "running" }],
            },
          },
        ]}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText(/子代理运行/)).toBeInTheDocument();
    expect(screen.getAllByText("scan").length).toBeGreaterThan(0);
  });

  it("shows a read-only banner instead of the composer", () => {
    renderPane(
      <ChatPane
        items={items}
        streaming={false}
        readOnly
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText(/只读连接/)).toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText(/发送消息/),
    ).not.toBeInTheDocument();
  });

  it("toggles dictation from the composer area", () => {
    const onToggleDictation = vi.fn();
    renderPane(
      <ChatPane
        items={items}
        streaming={false}
        dictation={{ recording: false, busy: false, message: null }}
        onToggleDictation={onToggleDictation}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "语音输入" }));

    expect(onToggleDictation).toHaveBeenCalledTimes(1);
  });

  it("finds text in the conversation with Ctrl+F", () => {
    renderPane(
      <ChatPane
        items={items}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = screen.getByLabelText("在会话中查找 (Ctrl+F)");
    fireEvent.change(input, { target: { value: "回答" } });

    expect(screen.getByText("第 1 / 1 个")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭查找" }));
    expect(screen.queryByLabelText(/^在会话中查找/)).not.toBeInTheDocument();
  });

  it("updates find matches when streamed items change", () => {
    const { rerender } = renderPane(
      <ChatPane
        items={items}
        streaming
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = screen.getByLabelText("在会话中查找 (Ctrl+F)");
    fireEvent.change(input, { target: { value: "回答" } });
    expect(screen.getByText("第 1 / 1 个")).toBeInTheDocument();

    rerender(
      <ShortcutProvider commands={[]}>
        <ChatPane
          items={[
            items[0],
            { kind: "assistant", id: "2", text: "回答，重新回答" },
            items[2],
          ]}
          streaming
          onSend={() => {}}
          onCancel={() => {}}
        />
      </ShortcutProvider>,
    );
    expect(screen.getByText("第 1 / 2 个")).toBeInTheDocument();
  });

  it("advertises Ctrl+F on the find input", () => {
    renderPane(
      <ChatPane
        items={items}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = screen.getByLabelText("在会话中查找 (Ctrl+F)");
    expect(input).toHaveAttribute("title", "在会话中查找 (Ctrl+F)");
    expect(input).toHaveAttribute("aria-keyshortcuts", "Control+F");
  });

  it("opens find with Ctrl+F while the composer has focus", () => {
    renderPane(
      <ChatPane
        items={items}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    // FR-010: `chat.find` sets allowInInput and the binding carries Ctrl, so the
    // dispatcher still fires instead of letting the textarea keep the key.
    const notPrevented = fireEvent.keyDown(
      screen.getByPlaceholderText(/发送消息/),
      { key: "f", ctrlKey: true },
    );

    // A match is intercepted (NFR-001 match side): fireEvent reports false once
    // preventDefault ran, so the browser's own find dialog cannot also open.
    expect(notPrevented).toBe(false);
    // One press, one panel: a second dispatch row would render two find inputs.
    expect(screen.getAllByLabelText(/^在会话中查找/)).toHaveLength(1);
  });

  it("no longer opens find with Ctrl+F after unmount", () => {
    const { unmount } = renderPane(
      <ChatPane
        items={items}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    unmount();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });

    expect(screen.queryByLabelText(/^在会话中查找/)).toBeNull();
  });

  it("sends on Enter and clears the composer", () => {
    const onSend = vi.fn();
    renderPane(
      <StatefulChatPane
        items={items}
        streaming={false}
        onSend={onSend}
        onCancel={() => {}}
      />,
    );

    const composer = screen.getByPlaceholderText(/发送消息/);
    fireEvent.change(composer, { target: { value: "继续" } });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: false });

    expect(onSend).toHaveBeenCalledWith("继续", []);
    expect(composer).toHaveValue("");
  });

  it("shows the draft it is given and reports edits", () => {
    const onDraftChange = vi.fn();
    renderPane(
      <ChatPane
        items={items}
        draft="未发送的草稿"
        onDraftChange={onDraftChange}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    const composer = screen.getByPlaceholderText(/发送消息/);
    expect(composer).toHaveValue("未发送的草稿");

    fireEvent.change(composer, { target: { value: "继续编辑" } });
    expect(onDraftChange).toHaveBeenCalledWith("继续编辑");
  });

  it("offers a stop button while streaming", () => {
    const onCancel = vi.fn();
    renderPane(
      <ChatPane
        items={items}
        streaming
        onSend={() => {}}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "停止 (Escape)" }));
    expect(onCancel).toHaveBeenCalled();
  });

  it("keeps the message list scrolled to the bottom as replies arrive", () => {
    const { rerender } = renderPane(
      <ChatPane
        items={[{ kind: "user", id: "1", text: "问题" }]}
        streaming
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    const list = screen.getByTestId("message-list");
    let scrollTop = 0;
    Object.defineProperty(list, "scrollTop", {
      get: () => scrollTop,
      set: (value) => {
        scrollTop = Number(value);
      },
      configurable: true,
    });
    Object.defineProperty(list, "scrollHeight", {
      get: () => 600,
      configurable: true,
    });
    Object.defineProperty(list, "clientHeight", {
      get: () => 300,
      configurable: true,
    });

    // rerender replaces the whole tree, so the provider stays wrapped around the pane.
    rerender(
      <ShortcutProvider commands={[]}>
        <ChatPane
          items={[
            { kind: "user", id: "1", text: "问题" },
            { kind: "assistant", id: "2", text: "回答" },
          ]}
          streaming
          onSend={() => {}}
          onCancel={() => {}}
        />
      </ShortcutProvider>,
    );

    expect(scrollTop).toBe(600);
  });

  it("offers a back-to-bottom button after scrolling up", () => {
    renderPane(
      <ChatPane
        items={[{ kind: "user", id: "1", text: "问题" }]}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    const list = screen.getByTestId("message-list");
    Object.defineProperty(list, "scrollTop", {
      get: () => 0,
      set: () => {},
      configurable: true,
    });
    Object.defineProperty(list, "scrollHeight", {
      get: () => 900,
      configurable: true,
    });
    Object.defineProperty(list, "clientHeight", {
      get: () => 300,
      configurable: true,
    });

    fireEvent.scroll(list);

    const button = screen.getByRole("button", { name: "回到底部" });
    fireEvent.click(button);

    expect(
      screen.queryByRole("button", { name: "回到底部" }),
    ).not.toBeInTheDocument();
  });

  it("offers regenerate on the last assistant reply", () => {
    const onRegenerate = vi.fn();
    renderPane(
      <ChatPane
        items={[
          { kind: "user", id: "1", text: "问题" },
          { kind: "assistant", id: "2", text: "回答" },
        ]}
        streaming={false}
        onRegenerate={onRegenerate}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    expect(onRegenerate).toHaveBeenCalled();
  });

  it("hides regenerate while a new turn is pending", () => {
    renderPane(
      <ChatPane
        items={[
          { kind: "user", id: "1", text: "问题" },
          { kind: "assistant", id: "2", text: "回答" },
          { kind: "user", id: "3", text: "继续" },
        ]}
        streaming
        onRegenerate={() => {}}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "重新生成" }),
    ).not.toBeInTheDocument();
  });

  it("branches only messages with a message id", () => {
    const onBranch = vi.fn();
    const branchItems: TranscriptItem[] = [
      { kind: "user", id: "1", text: "问题", messageId: "m1" },
      { kind: "assistant", id: "2", text: "回答", messageId: "m2" },
      { kind: "assistant", id: "3", text: "没有 id" },
    ];
    renderPane(
      <ChatPane
        items={branchItems}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
        onBranch={onBranch}
      />,
    );

    const buttons = screen.getAllByRole("button", { name: "分支" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    expect(onBranch.mock.calls).toEqual([["1"], ["2"]]);
  });

  it("offers always-allow only for unfinished tools with a tool name", () => {
    const onAlwaysAllowTool = vi.fn();
    const toolItems: TranscriptItem[] = [
      {
        kind: "tool",
        id: "1",
        toolCallId: "t1",
        title: "shell",
        status: "pending",
        toolName: "developer__shell",
      },
      {
        kind: "tool",
        id: "2",
        toolCallId: "t2",
        title: "mystery",
        status: "pending",
      },
      {
        kind: "tool",
        id: "3",
        toolCallId: "t3",
        title: "edit",
        status: "completed",
        toolName: "developer__edit",
      },
    ];
    renderPane(
      <ChatPane
        items={toolItems}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
        onAlwaysAllowTool={onAlwaysAllowTool}
      />,
    );

    const buttons = screen.getAllByRole("button", { name: "始终允许此工具" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onAlwaysAllowTool).toHaveBeenCalledWith("developer__shell");
  });

  it("offers a preview for tool output with a local server", () => {
    const onPreviewTool = vi.fn();
    const toolItems: TranscriptItem[] = [
      {
        kind: "tool",
        id: "1",
        toolCallId: "t1",
        title: "shell",
        status: "completed",
        output: "ready at http://localhost:5173/",
      },
    ];
    renderPane(
      <ChatPane
        items={toolItems}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
        onPreviewTool={onPreviewTool}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览" }));

    expect(onPreviewTool).toHaveBeenCalledWith(5173);
  });

  it("renders goose status notices", () => {
    renderPane(
      <ChatPane
        items={items}
        notice="Context compacted — earlier messages archived"
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(
      screen.getByText("Context compacted — earlier messages archived"),
    ).toBeInTheDocument();
  });

  it("summarizes this turn's file changes", () => {
    renderPane(
      <ChatPane
        items={[
          { kind: "user", id: "1", text: "改文件" },
          {
            kind: "tool",
            id: "2",
            toolCallId: "t1",
            title: "edit",
            status: "completed",
            diffs: [{ path: "src/a.ts", oldText: "one", newText: "two" }],
          },
        ]}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText("本轮改动 1 个文件")).toBeInTheDocument();
    expect(screen.getAllByText("src/a.ts")).toHaveLength(2);
  });

  it("offers to undo this turn's files", () => {
    const onUndoFiles = vi.fn();
    renderPane(
      <ChatPane
        items={[
          { kind: "user", id: "1", text: "改文件" },
          {
            kind: "tool",
            id: "2",
            toolCallId: "t1",
            title: "edit",
            status: "completed",
            diffs: [{ path: "src/a.ts", oldText: "one", newText: "two" }],
          },
        ]}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
        onUndoFiles={onUndoFiles}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "撤销本轮文件" }),
    );
    expect(onUndoFiles).toHaveBeenCalled();
  });

  it("shows the degradation reason after a parse failure", () => {
    renderPane(
      <ChatPane
        items={[
          { kind: "user", id: "1", text: "问题" },
          {
            kind: "tool",
            id: "2",
            toolCallId: "t1",
            title: "read",
            status: "failed",
            output:
              "The tool call could not be parsed: missing field `path`. Reply with one strict JSON object.",
          },
        ]}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(
      screen.getByText("模型工具调用解析失败，已按降级阶梯提示改用纯文本"),
    ).toBeInTheDocument();
  });

  it("hides the degradation reason after a new user turn", () => {
    renderPane(
      <ChatPane
        items={[
          {
            kind: "tool",
            id: "1",
            toolCallId: "t1",
            title: "read",
            status: "failed",
            output: "The tool call could not be parsed: bad json",
          },
          { kind: "user", id: "2", text: "重试" },
        ]}
        streaming={false}
        onSend={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(
      screen.queryByText("模型工具调用解析失败，已按降级阶梯提示改用纯文本"),
    ).not.toBeInTheDocument();
  });
});
