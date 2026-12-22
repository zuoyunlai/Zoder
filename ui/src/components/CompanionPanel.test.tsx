import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import { CompanionPanel } from "./CompanionPanel";
import { COMPANION_SCREEN_PATH } from "../companion";

const html = '<button data-choice="a">方案 A</button>';

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
  isTauriMock.mockReset();
  isTauriMock.mockReturnValue(true);
});

function mockScreen() {
  invokeMock.mockImplementation(
    (command: string, args: { relative?: string }) => {
      if (
        command === "read_workspace_file" &&
        args.relative === COMPANION_SCREEN_PATH
      ) {
        return Promise.resolve(html);
      }
      if (command === "read_workspace_file") {
        return Promise.reject(new Error("not found"));
      }
      return Promise.resolve();
    },
  );
}

describe("CompanionPanel", () => {
  it("renders the screen and records a choice", async () => {
    mockScreen();
    const send = vi.fn();

    render(
      <CompanionPanel
        workspace="G:\\work"
        revision={1}
        onSend={send}
      />,
    );

    const iframe = await screen.findByTitle("可视化选项");
    expect(iframe.getAttribute("srcdoc")).toContain('data-choice="a"');
    expect(iframe.getAttribute("srcdoc")).toContain("zoder-companion");

    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "zoder-companion", choice: "a", label: "方案 A" },
      }),
    );

    expect(await screen.findByText(/已选择 方案 A/)).toBeInTheDocument();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "write_workspace_file",
        expect.objectContaining({ relative: ".zoder/companion/events.jsonl" }),
      ),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "发送给智能体" }),
    );
    expect(send).toHaveBeenCalledWith("可视化选择：方案 A");
  });

  it("does not read the screen outside the desktop runtime", async () => {
    isTauriMock.mockReturnValue(false);

    const { container } = render(
      <CompanionPanel workspace="G:\\work" revision={1} />,
    );

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("renders nothing when the screen file is missing", async () => {
    invokeMock.mockRejectedValue(new Error("not found"));

    const { container } = render(
      <CompanionPanel workspace="G:\\work" revision={1} />,
    );

    await waitFor(() => expect(invokeMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
