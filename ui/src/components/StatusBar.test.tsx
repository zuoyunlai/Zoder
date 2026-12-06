import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StatusBar } from "./StatusBar";

describe("StatusBar", () => {
  afterEach(cleanup);

  it("shows connection state and model", () => {
    render(<StatusBar status="ready" model="deepseek-chat" usage={null} />);

    expect(screen.getByText("就绪")).toBeInTheDocument();
    expect(screen.getByText("deepseek-chat")).toBeInTheDocument();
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

  it("copies the context usage", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <StatusBar
        status="ready"
        usage={{ used: 32_000, size: 128_000 }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "上下文用量" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("32,000 / 128,000 (25%)"),
    );
    expect(screen.getByText("已复制")).toBeInTheDocument();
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
