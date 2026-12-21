import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import type { ContextReport } from "../acp/connection";
import type { TranscriptItem } from "../acp/transcript";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { ContextInspector } from "./ContextInspector";

const transcriptMocks = vi.hoisted(() => ({
  list: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
  read: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
}));

vi.mock("../transcripts", () => ({
  listTranscriptArchives: (...args: unknown[]) => transcriptMocks.list(...args),
  readTranscriptArchive: (...args: unknown[]) => transcriptMocks.read(...args),
}));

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

/**
 * ContextInspector contributes an unconditional `dialog` entry through
 * `useShortcutScope`, which requires a provider; `commands={[]}` is enough.
 */
function renderInspector(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

describe("ContextInspector", () => {
  beforeEach(() => {
    transcriptMocks.list.mockReset();
    transcriptMocks.list.mockResolvedValue([]);
    transcriptMocks.read.mockReset();
    transcriptMocks.read.mockResolvedValue(null);
  });

  afterEach(cleanup);

  it("lists segments with token shares and reveals a redacted summary", () => {
    renderInspector(<ContextInspector report={report} onClose={() => {}} />);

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
    renderInspector(<ContextInspector report={report} onClose={() => {}} />);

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
    renderInspector(
      <ContextInspector
        report={report}
        messageItems={
          [
            { kind: "user", id: "u1", text: "x".repeat(397) },
            { kind: "assistant", id: "a1", text: "y".repeat(1197) },
          ] as TranscriptItem[]
        }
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

  it("lists pre-compaction archives and reveals a redacted transcript", async () => {
    transcriptMocks.list.mockResolvedValue([
      { id: "1-abc", createdAt: Date.now(), bytes: 2048 },
    ]);
    transcriptMocks.read.mockResolvedValue(`{"text":"${SECRET}"}`);

    renderInspector(
      <ContextInspector report={report} sessionId="s1" onClose={() => {}} />,
    );

    await waitFor(() =>
      expect(screen.getByText("查看归档")).toBeInTheDocument(),
    );
    expect(transcriptMocks.list).toHaveBeenCalledWith("s1", undefined);

    fireEvent.click(screen.getByRole("button", { name: "查看归档" }));

    await waitFor(() =>
      expect(transcriptMocks.read).toHaveBeenCalledWith(
        "s1",
        "1-abc",
        undefined,
      ),
    );
    expect(
      await screen.findByText(/显示时已脱敏，文件保存在应用数据目录/),
    ).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(SECRET))).not.toBeInTheDocument();
    expect(screen.getByText(/\*{20,}/)).toBeInTheDocument();
  });

  it("loads archives for the owning backend", async () => {
    renderInspector(
      <ContextInspector
        report={report}
        sessionId="s1"
        backendId="alpha"
        onClose={() => {}}
      />,
    );

    await waitFor(() =>
      expect(transcriptMocks.list).toHaveBeenCalledWith("s1", "alpha"),
    );
  });

  it("closes with the button and Escape", () => {
    const onClose = vi.fn();
    renderInspector(<ContextInspector report={report} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
