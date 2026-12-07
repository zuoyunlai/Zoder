import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StatusBar } from "./StatusBar";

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

describe("StatusBar", () => {
  afterEach(cleanup);

  it("shows connection state and model", () => {
    render(<StatusBar status="ready" model="deepseek-chat" usage={null} />);

    expect(screen.getByText("就绪")).toBeInTheDocument();
    expect(screen.getByText("deepseek-chat")).toBeInTheDocument();
  });

  it("shows when the symbol index is building", () => {
    render(<StatusBar status="ready" usage={null} indexing />);

    expect(screen.getByText("符号索引中…")).toBeInTheDocument();
  });

  it("shows context usage with a percentage", () => {
    render(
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
    render(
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
    expect(screen.getByText("已复制")).toBeInTheDocument();
  });

  it("lists the context segments with token counts", () => {
    render(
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

  it("explains when the provider manages the context", () => {
    render(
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
    render(
      <StatusBar status="ready" usage={{ used: 96_000, size: 100_000 }} />,
    );

    const usage = screen.getByLabelText("上下文用量");
    expect(usage).toHaveTextContent("(96%)");
    expect(usage.className).toContain("text-destructive");
  });
});
