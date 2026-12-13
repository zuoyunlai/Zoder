import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MarkdownMessage } from "./MarkdownMessage";
import { MessageBubble } from "./MessageBubble";

describe("MarkdownMessage", () => {
  afterEach(cleanup);

  it("renders emphasis, lists, and inline code", () => {
    render(<MarkdownMessage text={"**加粗** 和 `code`\n\n- 一\n- 二"} />);

    expect(screen.getByText("加粗").tagName).toBe("STRONG");
    expect(screen.getByText("code").tagName).toBe("CODE");
    expect(screen.getByText("一").closest("li")).not.toBeNull();
  });

  it("renders fenced code blocks with a copy button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(<MarkdownMessage text={"```ts\nconst a = 1;\n```"} />);
    expect(screen.getByText("ts")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("const a = 1;"),
    );
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("toggles wrapping for long code lines", () => {
    render(<MarkdownMessage text={"```text\nvery long line\n```"} />);
    const pre = screen.getByText("very long line").closest("pre");

    expect(pre).not.toHaveClass("whitespace-pre-wrap");
    fireEvent.click(screen.getByRole("button", { name: "自动换行" }));
    expect(pre).toHaveClass("whitespace-pre-wrap");
    fireEvent.click(screen.getByRole("button", { name: "自动换行" }));
    expect(pre).not.toHaveClass("whitespace-pre-wrap");
  });

  it("renders images lazily without a referrer", () => {
    render(
      <MarkdownMessage text={"![shot](https://example.com/shot.png)"} />,
    );

    const image = screen.getByRole("img", { name: "shot" });
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(image.className).toContain("max-w-full");
  });

  it("does not render raw html", () => {
    render(<MarkdownMessage text={"<img src=x onerror=alert(1)>"} />);

    expect(document.querySelector("img")).toBeNull();
  });

  it("keeps safe links and drops javascript urls", () => {
    render(
      <MarkdownMessage
        text={"[docs](https://example.com) [bad](javascript:alert(1))"}
      />,
    );

    const safe = screen.getByRole("link", { name: "docs" });
    expect(safe).toHaveAttribute("href", "https://example.com");
    expect(safe).toHaveAttribute("rel", "noreferrer noopener");
    expect(safe.className).toContain("text-primary");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    expect(screen.getByText("bad")).toBeInTheDocument();
  });

  it("renders task list checkboxes with the theme accent", () => {
    render(<MarkdownMessage text={"- [x] 已完成\n- [ ] 未完成"} />);

    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toBeChecked();
    expect(boxes[1]).not.toBeChecked();
    expect(boxes[0].className).toContain("accent-primary");
  });
});

describe("MessageBubble", () => {
  afterEach(cleanup);

  it("renders assistant replies as markdown", () => {
    render(
      <MessageBubble
        item={{ kind: "assistant", id: "1", text: "**好**" }}
      />,
    );

    expect(screen.getByText("好").tagName).toBe("STRONG");
  });

  it("keeps user messages literal", () => {
    render(
      <MessageBubble item={{ kind: "user", id: "2", text: "**好**" }} />,
    );

    expect(screen.getByText("**好**")).toBeInTheDocument();
  });

  it("renders notices as a divider", () => {
    render(
      <MessageBubble
        item={{ kind: "notice", id: "3", text: "上下文已压缩" }}
      />,
    );

    expect(
      screen.getByRole("separator", { name: "上下文已压缩" }),
    ).toBeInTheDocument();
  });
});
