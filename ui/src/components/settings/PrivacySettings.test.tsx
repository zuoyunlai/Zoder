import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import { PrivacySettings } from "./PrivacySettings";

describe("PrivacySettings", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => {
      if (command === "get_redaction_rules") {
        return Promise.resolve({
          patterns: ["secret-[0-9]+"],
          builtin: ["ghp_[A-Za-z0-9]{30,}"],
          path: "C:\\config\\redaction.yaml",
        });
      }
      if (command === "preview_redaction") {
        return Promise.resolve("hello ************");
      }
      if (command === "save_redaction_rules") {
        return Promise.resolve({
          patterns: ["secret-[0-9]+", "internal-[A-Z]+"],
          builtin: [],
          path: "C:\\config\\redaction.yaml",
        });
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("loads, previews and saves custom rules", async () => {
    render(<PrivacySettings />);

    const rules = await screen.findByLabelText("自定义脱敏规则");
    expect(rules).toHaveValue("secret-[0-9]+");

    fireEvent.change(rules, {
      target: { value: "secret-[0-9]+\ninternal-[A-Z]+" },
    });
    fireEvent.change(screen.getByLabelText("测试文本"), {
      target: { value: "hello secret-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试脱敏" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("preview_redaction", {
        text: "hello secret-123",
        patterns: ["secret-[0-9]+", "internal-[A-Z]+"],
      }),
    );
    expect(await screen.findByText("hello ************")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存规则" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_redaction_rules", {
        patterns: ["secret-[0-9]+", "internal-[A-Z]+"],
      }),
    );
    expect(await screen.findByText(/已保存/)).toBeInTheDocument();
  });

  it("shows a validation error from the backend", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "get_redaction_rules") {
        return Promise.resolve({ patterns: [], builtin: [], path: "" });
      }
      if (command === "preview_redaction") {
        return Promise.reject(new Error("第 1 条规则无效：("));
      }
      return Promise.resolve(undefined);
    });

    render(<PrivacySettings />);
    fireEvent.change(await screen.findByLabelText("测试文本"), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试脱敏" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "第 1 条规则无效",
    );
  });
});
