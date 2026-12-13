import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MessageBubble } from "./MessageBubble";

describe("MessageBubble", () => {
  afterEach(cleanup);

  it("shows per-message speed and cost with a details popover", () => {
    render(
      <MessageBubble
        item={{
          kind: "assistant",
          id: "a1",
          text: "回答",
          messageId: "m1",
          usage: {
            inputTokens: 23000,
            outputTokens: 1100,
            totalTokens: 24000,
            cacheReadTokens: 19000,
            elapsedMs: 5500,
            timeToFirstTokenMs: 267,
            cost: 0.0012,
            costSource: "estimated",
          },
        }}
      />,
    );

    expect(
      screen.getByText("200 tok/s · ~$0.0012 · 24k tok"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "用量详情" }));

    expect(screen.getByText("缓存读取")).toBeInTheDocument();
    expect(screen.getByText("（占输入的 83%）")).toBeInTheDocument();
    expect(screen.getByText("267ms")).toBeInTheDocument();
    expect(screen.getByText("5.5s")).toBeInTheDocument();
    expect(screen.getByText("（估算）")).toBeInTheDocument();
  });

  it("copies an assistant reply", async () => {    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MessageBubble
        item={{ kind: "assistant", id: "a1", text: "**回答**" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制消息" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("**回答**"));
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("quotes a message into the composer", () => {
    const onQuote = vi.fn();
    render(
      <MessageBubble
        item={{ kind: "assistant", id: "a1", text: "需要引用的内容" }}
        onQuote={onQuote}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "引用消息" }));

    expect(onQuote).toHaveBeenCalledWith("需要引用的内容");
  });

  it("collapses thinking by default and expands it on request", () => {
    const { container, rerender } = render(
      <MessageBubble
        item={{ kind: "thought", id: "t1", text: "先分析需求" }}
      />,
    );

    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(screen.getByText("思考过程")).toBeInTheDocument();

    rerender(
      <MessageBubble
        item={{ kind: "thought", id: "t1", text: "先分析需求" }}
        showThinking
      />,
    );

    expect(container.querySelector("details")).toBeNull();
    expect(screen.getByText("先分析需求")).toBeInTheDocument();
  });

  it("copies a user message", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MessageBubble item={{ kind: "user", id: "u1", text: "你好" }} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制消息" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("你好"));
  });

  it("branches a user and an assistant message", () => {
    const onBranch = vi.fn();
    const { rerender } = render(
      <MessageBubble
        item={{ kind: "user", id: "u1", text: "问题", messageId: "m1" }}
        onBranch={onBranch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "分支" }));
    expect(onBranch).toHaveBeenCalledTimes(1);
    expect(onBranch).toHaveBeenCalledWith("u1");

    rerender(
      <MessageBubble
        item={{ kind: "assistant", id: "a1", text: "回答", messageId: "m2" }}
        onBranch={onBranch}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "分支" }));
    expect(onBranch).toHaveBeenCalledTimes(2);
  });

  it("hides the branch action for thoughts and errors", () => {
    const onBranch = vi.fn();
    const { rerender } = render(
      <MessageBubble
        item={{ kind: "thought", id: "t1", text: "想" }}
        onBranch={onBranch}
      />,
    );
    expect(screen.queryByRole("button", { name: "分支" })).toBeNull();

    rerender(
      <MessageBubble
        item={{ kind: "error", id: "e1", text: "错" }}
        onBranch={onBranch}
      />,
    );
    expect(screen.queryByRole("button", { name: "分支" })).toBeNull();
  });

  it("shows images and text files attached to a user message", () => {
    render(
      <MessageBubble
        item={{
          kind: "user",
          id: "u2",
          text: "",
          attachments: [
            {
              name: "shot.png",
              kind: "image",
              mimeType: "image/png",
              dataUrl: "data:image/png;base64,AAAA",
            },
            {
              name: "notes.md",
              kind: "text",
              mimeType: "text/markdown",
              text: "# hi",
            },
          ],
        }}
      />,
    );

    expect(screen.getByRole("img", { name: "shot.png" })).toBeInTheDocument();
    expect(screen.getByText("notes.md")).toBeInTheDocument();
  });
});
