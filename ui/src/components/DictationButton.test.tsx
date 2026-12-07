import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DictationButton } from "./DictationButton";
import { setFeatureEnabled } from "../features";

describe("DictationButton", () => {
  afterEach(cleanup);

  it("hides when dictation is disabled", () => {
    setFeatureEnabled("Dictation", false);
    render(
      <DictationButton
        recording={false}
        busy={false}
        message={null}
        onToggle={() => {}}
      />,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    setFeatureEnabled("Dictation", true);
  });

  it("toggles dictation and shows the recording state", () => {
    const onToggle = vi.fn();
    const view = render(
      <DictationButton
        recording={false}
        busy={false}
        message={null}
        onToggle={onToggle}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "语音输入" }));
    expect(onToggle).toHaveBeenCalledTimes(1);

    view.rerender(
      <DictationButton
        recording
        busy={false}
        message={null}
        onToggle={onToggle}
      />,
    );

    const stop = screen.getByRole("button", { name: "停止听写" });
    expect(stop).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/正在录音/)).toBeInTheDocument();
  });

  it("shows the transcribing state and errors", () => {
    const view = render(
      <DictationButton
        recording={false}
        busy
        message={null}
        onToggle={() => {}}
      />,
    );

    expect(screen.getByRole("button", { name: "处理中…" })).toBeDisabled();

    view.rerender(
      <DictationButton
        recording={false}
        busy={false}
        message="当前聊天模型不接受音频输入"
        onToggle={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "当前聊天模型不接受音频输入",
    );
  });
});
