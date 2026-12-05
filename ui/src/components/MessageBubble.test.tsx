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

  it("copies an assistant reply", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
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
    expect(screen.getByText("已复制")).toBeInTheDocument();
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
});
