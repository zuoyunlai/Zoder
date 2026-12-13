import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { StatusBar } from "./StatusBar";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { emptyUsageTotals } from "../usage";
const report = {
  model: {
    provider: "zoder-deepseek",
    modelName: "deepseek-flash",
    contextLimit: 131072,
  },
  totalTokens: 1200,
  segments: [
    { category: "system_prompt" as const, label: "System prompt", tokenCount: 1000 },
    {
      category: "messages" as const,
      label: "Messages",
      tokenCount: 200,
      parts: [{ label: "m1", tokenCount: 120 }],
    },
  ],
  providerManagesContext: false,
  autoCompactionPending: true,
};

/**
 * StatusBar mounts ContextInspector, which contributes a `dialog` entry through
 * `useShortcutScope`; that hook requires a provider. `commands={[]}` is enough.
 */
function renderBar(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

describe("StatusBar", () => {
  afterEach(cleanup);

  it("shows connection state and model", () => {
    renderBar(<StatusBar status="ready" model="deepseek-chat" usage={null} />);

    expect(screen.getByText("就绪")).toBeInTheDocument();
    expect(screen.getByText("deepseek-chat")).toBeInTheDocument();
  });

  it("shows when the symbol index is building", () => {
    renderBar(<StatusBar status="ready" usage={null} indexing />);

    expect(screen.getByText("符号索引中…")).toBeInTheDocument();
  });

  it("shows context usage with a percentage", () => {
    renderBar(
      <StatusBar
        status="streaming"
        usage={{ used: 32_000, size: 128_000 }}
      />,
    );

    expect(screen.getByText("生成中")).toBeInTheDocument();
    expect(screen.getByLabelText("上下文用量")).toHaveTextContent(
      "32,000 / 128,000 (25%)",
    );
  });

  it("opens the context report and copies the usage", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const onLoadContextReport = vi.fn();
    renderBar(
      <StatusBar
        status="ready"
        usage={{ used: 32_000, size: 128_000 }}
        contextReport={report}
        onLoadContextReport={onLoadContextReport}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "上下文用量" }));
    expect(onLoadContextReport).toHaveBeenCalledTimes(1);
    expect(screen.getByText("deepseek-flash")).toBeInTheDocument();
    expect(screen.getByText("下一轮将自动压缩")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制用量" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("32,000 / 128,000 (25%)"),
    );
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("lists the context segments with token counts", () => {
    renderBar(
      <StatusBar
        status="ready"
        usage={{ used: 32_000, size: 128_000 }}
        contextReport={report}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "上下文用量" }));

    expect(screen.getByText("System prompt")).toBeInTheDocument();
    expect(screen.getByText("1,000")).toBeInTheDocument();
    expect(screen.getByText("m1")).toBeInTheDocument();
  });

  it("opens the context inspector from the composition popover", () => {
    renderBar(
      <StatusBar
        status="ready"
        usage={{ used: 32_000, size: 128_000 }}
        contextReport={report}
        messageItems={[
          { kind: "user", id: "u1", text: "hello" },
        ] as never}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "上下文用量" }));
    fireEvent.click(
      screen.getByRole("button", { name: "上下文检查器" }),
    );

    expect(
      screen.getByRole("dialog", { name: "上下文检查器" }),
    ).toBeInTheDocument();
    expect(screen.getByText("会话消息（估算）")).toBeInTheDocument();
  });

  it("explains when the provider manages the context", () => {
    renderBar(
      <StatusBar
        status="ready"
        usage={{ used: 32_000, size: 128_000 }}
        contextReport={{
          ...report,
          segments: [],
          providerManagesContext: true,
          autoCompactionPending: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "上下文用量" }));

    expect(
      screen.getByText("该 provider 自行管理上下文，无法拆分"),
    ).toBeInTheDocument();
    expect(screen.queryByText("System prompt")).not.toBeInTheDocument();
  });

  it("warns when the context window is nearly full", () => {
    renderBar(
      <StatusBar status="ready" usage={{ used: 96_000, size: 100_000 }} />,
    );

    const usage = screen.getByLabelText("上下文用量");
    expect(usage).toHaveTextContent("(96%)");
    expect(usage.className).toContain("text-destructive");
  });

  it("offers to undo the last turn's files", () => {
    const onUndoFiles = vi.fn();
    renderBar(
      <StatusBar status="ready" usage={null} onUndoFiles={onUndoFiles} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "撤销上轮文件" }));
    expect(onUndoFiles).toHaveBeenCalled();
  });

  it("shows turn and session cost with the pricing source", () => {
    const turn = {
      ...emptyUsageTotals(),
      messages: 1,
      input: 1200,
      output: 340,
      cacheRead: 1000,
      cost: 0.0042,
      estimated: true,
      elapsedMs: 4200,
    };
    const session = {
      ...emptyUsageTotals(),
      messages: 3,
      input: 5000,
      output: 1200,
      cacheRead: 4000,
      cost: 0.42,
      estimated: true,
      elapsedMs: 12000,
    };
    renderBar(
      <StatusBar
        status="ready"
        usage={null}
        sessionUsage={{ turn, session }}
      />,
    );

    const cost = screen.getByText("本轮 $0.0042 · 累计 $0.42");
    expect(cost).toBeInTheDocument();
    expect(cost.getAttribute("title")).toContain("按 API 价估算");
    expect(cost.getAttribute("title")).toContain("缓存读取 4,000");
  });

  it("marks unknown cost instead of guessing", () => {
    const totals = {
      ...emptyUsageTotals(),
      messages: 2,
      costKnown: false,
      cost: 0.5,
      input: 10,
      output: 5,
    };
    renderBar(
      <StatusBar
        status="ready"
        usage={null}
        sessionUsage={{ turn: totals, session: totals }}
      />,
    );

    expect(
      screen.getByText("本轮 成本未知 · 累计 成本未知"),
    ).toBeInTheDocument();
  });
});
