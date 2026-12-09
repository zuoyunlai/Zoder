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

    const idle = screen.getByRole("button", { name: "语音输入" });
    expect(idle.querySelector(".lucide-audio-lines")).not.toBeNull();
    fireEvent.click(idle);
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
    expect(stop).toHaveAttribute(
      "title",
      "正在录音；停止后转为文字并填入输入框",
    );
    expect(screen.queryByText(/正在录音/)).not.toBeInTheDocument();
  });

  it("shows the transcribing state and keeps errors accessible only", () => {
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

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("当前聊天模型不接受音频输入");
    expect(alert).toHaveClass("sr-only");
    expect(screen.getByRole("button", { name: "语音输入" })).toHaveAttribute(
      "title",
      "当前聊天模型不接受音频输入",
    );
  });
});
