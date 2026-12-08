import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ContextReport } from "../acp/connection";
import { ContextInspector } from "./ContextInspector";

const SECRET = "sk-AbCdEfGhIjKlMnOpQrStUvWxYz012345";

const report: ContextReport = {
  model: { provider: "zoder-deepseek", modelName: "deepseek", contextLimit: 2000 },
  totalTokens: 1200,
  providerManagesContext: false,
  autoCompactionPending: true,
  segments: [
    { category: "system_prompt", label: "System prompt", tokenCount: 600 },
    {
      category: "messages",
      label: "Messages",
      tokenCount: 400,
      parts: [{ label: "m1", tokenCount: 400 }],
    },
    {
      category: "compaction_summary",
      label: "Compaction",
      tokenCount: 200,
      contentPreview: `summary with ${SECRET}`,
    },
  ],
};

describe("ContextInspector", () => {
  afterEach(cleanup);

  it("lists segments with token shares and reveals a redacted summary", () => {
    render(<ContextInspector report={report} onClose={() => {}} />);

    expect(screen.getByText("System prompt")).toBeInTheDocument();
    expect(screen.getByText("Messages")).toBeInTheDocument();
    expect(screen.getByText(/50%/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Compaction/ }));

    expect(
      screen.getByText("压缩摘要（可能含敏感内容）"),
    ).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(SECRET))).not.toBeInTheDocument();
    expect(screen.getByText(/\*{20,}/)).toBeInTheDocument();
  });

  it("copies redacted JSON", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<ContextInspector report={report} onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "复制 JSON" }));

    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls[0][0] as string;
    expect(text).toContain("compaction_summary");
    expect(text).not.toContain(SECRET);
  });

  it("shows estimated message tokens and copies them", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <ContextInspector
        report={report}
        messageEstimates={[
          { label: "1. 用户消息", tokens: 100 },
          { label: "2. 助手消息", tokens: 300 },
        ]}
        onClose={() => {}}
      />,
    );

    expect(screen.getByText("会话消息（估算）")).toBeInTheDocument();
    expect(screen.getByText("1. 用户消息")).toBeInTheDocument();
    expect(screen.getByText(/75%/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制 JSON" }));

    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls[0][0] as string;
    expect(text).toContain("messageEstimates");
    expect(text).toContain("助手消息");
  });

  it("closes with the button and Escape", () => {
    const onClose = vi.fn();
    render(<ContextInspector report={report} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
