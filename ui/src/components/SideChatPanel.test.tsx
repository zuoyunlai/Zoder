import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithShortcuts as render } from "../test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SideChatState } from "../state/store";
import { setLanguage } from "../i18n";
import { SideChatPanel } from "./SideChatPanel";

function baseSideChat(
  overrides: Partial<SideChatState> = {},
): SideChatState {
  return {
    sessionId: "side1",
    items: [],
    status: "ready",
    error: null,
    permission: null,
    ...overrides,
  };
}

function renderPanel(
  sideChat: SideChatState | null,
  overrides: Partial<Parameters<typeof SideChatPanel>[0]> = {},
) {
  const props = {
    sideChat,
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onAnswerPermission: vi.fn(),
    onRejectPermission: vi.fn(),
    ...overrides,
  };
  render(<SideChatPanel {...props} />);
  return props;
}

describe("SideChatPanel", () => {
  afterEach(() => {
    cleanup();
    setLanguage("zh");
  });

  it("starts a side chat from the empty state", () => {
    const props = renderPanel(null);
    fireEvent.click(screen.getByRole("button", { name: "开始侧边对话" }));
    expect(props.onOpen).toHaveBeenCalled();
  });

  it("sends a question on Enter and renders the transcript", () => {
    const props = renderPanel(
      baseSideChat({
        items: [
          { kind: "user", id: "u1", text: "为什么会这样" },
          { kind: "assistant", id: "a1", text: "因为如此" },
        ],
      }),
    );

    expect(screen.getByText("为什么会这样")).toBeInTheDocument();
    expect(screen.getByText("因为如此")).toBeInTheDocument();

    const input = screen.getByLabelText("侧边问题");
    fireEvent.change(input, { target: { value: "继续问" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onSend).toHaveBeenCalledWith("继续问");
  });

  it("shows a stop button while streaming", () => {
    const props = renderPanel(baseSideChat({ status: "streaming" }));
    fireEvent.click(screen.getByRole("button", { name: "停止侧边对话" }));
    expect(props.onCancel).toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "发送侧边问题" }),
    ).not.toBeInTheDocument();
  });

  it("renders the side permission dialog", () => {
    const props = renderPanel(
      baseSideChat({
        permission: {
          title: "shell",
          options: [
            {
              optionId: "allow_once",
              name: "允许一次",
              kind: "allow_once",
            },
          ],
        },
      }),
    );

    expect(screen.getByText("需要审批")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    expect(props.onAnswerPermission).toHaveBeenCalledWith("allow_once");
  });

  it("offers a retry when the fork failed", () => {
    const props = renderPanel(
      baseSideChat({
        sessionId: "",
        status: "error",
        error: "分叉失败",
      }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent("分叉失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(props.onOpen).toHaveBeenCalled();
  });
});
