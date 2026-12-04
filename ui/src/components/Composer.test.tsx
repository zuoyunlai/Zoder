import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Composer } from "./Composer";

function Harness({
  onSend,
  streaming = false,
}: {
  onSend: (text: string) => void;
  streaming?: boolean;
}) {
  const [value, setValue] = useState("");
  return (
    <Composer
      streaming={streaming}
      value={value}
      onChange={setValue}
      onSend={onSend}
      onCancel={() => {}}
    />
  );
}

describe("Composer", () => {
  afterEach(cleanup);

  it("sends trimmed text on Enter and clears the box", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: " 你好 " } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onSend).toHaveBeenCalledWith("你好");
    expect(composer).toHaveValue("");
  });

  it("does not send while an IME composition is active", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "你好" } });
    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(composer).toHaveValue("你好");
  });

  it("inserts a newline on Shift+Enter instead of sending", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    const composer = screen.getByPlaceholderText("输入消息，Enter 发送");
    fireEvent.change(composer, { target: { value: "第一行" } });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(composer).toHaveValue("第一行");
  });
});
