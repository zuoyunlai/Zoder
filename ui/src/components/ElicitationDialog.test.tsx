import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent,  screen } from "@testing-library/react";
import { ElicitationDialog } from "./ElicitationDialog";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import type { ShortcutCommand } from "../shortcuts/types";

import { renderWithShortcuts as render } from "../test-utils";

const request = {
  mode: "form",
  sessionId: "s1",
  message: "请填写发布信息",
  requestedSchema: {
    type: "object",
    title: "发布会",
    properties: {
      name: { type: "string", title: "名称" },
      channel: {
        type: "string",
        title: "渠道",
        oneOf: [
          { const: "stable", title: "稳定版" },
          { const: "beta", title: "测试版" },
        ],
      },
      urgent: { type: "boolean", title: "紧急" },
      tags: {
        type: "array",
        title: "标签",
        items: { type: "string", enum: ["a", "b"] },
      },
      when: { type: "number", title: "时间" },
    },
    required: ["name"],
  },
} as never;

const onSubmit = vi.fn();
const onDecline = vi.fn();
const onCancel = vi.fn();

afterEach(() => {
  cleanup();
  onSubmit.mockClear();
  onDecline.mockClear();
  onCancel.mockClear();
});

describe("ElicitationDialog", () => {
  it("renders the form and submits the collected values", () => {
    render(
      <ElicitationDialog
        request={request}
        onSubmit={onSubmit}
        onDecline={onDecline}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText("请填写发布信息")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "提交" });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "发布" },
    });
    fireEvent.change(screen.getByLabelText("渠道"), {
      target: { value: "beta" },
    });
    fireEvent.click(screen.getByLabelText("紧急"));
    fireEvent.click(screen.getByLabelText("b"));
    fireEvent.change(screen.getByLabelText("时间"), {
      target: { value: "5" },
    });

    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(onSubmit).toHaveBeenCalledWith({
      name: "发布",
      channel: "beta",
      urgent: true,
      tags: ["b"],
      when: 5,
    });
  });

  it("renders multiline and date fields with hints", () => {
    const extended = {
      mode: "form",
      sessionId: "s1",
      message: "补充信息",
      requestedSchema: {
        type: "object",
        properties: {
          notes: {
            type: "string",
            title: "备注",
            format: "multiline",
            maxLength: 20,
          },
          day: { type: "string", title: "日期", format: "date" },
        },
        required: ["notes", "day"],
      },
    } as never;

    render(
      <ElicitationDialog
        request={extended}
        onSubmit={onSubmit}
        onDecline={onDecline}
        onCancel={onCancel}
      />,
    );

    const notes = screen.getByLabelText("备注") as HTMLTextAreaElement;
    expect(notes.tagName).toBe("TEXTAREA");
    expect(notes).toHaveAttribute("maxLength", "20");
    expect(screen.getByText("不超过 20 个字符")).toBeInTheDocument();

    const day = screen.getByLabelText("日期") as HTMLInputElement;
    expect(day.getAttribute("type")).toBe("date");
    expect(screen.getByText("格式：YYYY-MM-DD")).toBeInTheDocument();

    fireEvent.change(notes, { target: { value: "第一行\n第二行" } });
    fireEvent.change(day, { target: { value: "2026-12-09" } });
    fireEvent.click(screen.getByRole("button", { name: "提交" }));

    expect(onSubmit).toHaveBeenCalledWith({
      notes: "第一行\n第二行",
      day: "2026-12-09",
    });
  });

  it("declines and cancels", () => {
    render(
      <ElicitationDialog
        request={request}
        onSubmit={onSubmit}
        onDecline={onDecline}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onDecline).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("restores focus to the opener when it closes", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const view = render(
      <ElicitationDialog
        request={request}
        onSubmit={onSubmit}
        onDecline={onDecline}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole("dialog")).toHaveFocus();
    view.unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("closes on Escape and consumes the key", () => {
    render(
      <ElicitationDialog
        request={request}
        onSubmit={onSubmit}
        onDecline={onDecline}
        onCancel={onCancel}
      />,
    );

    // A consumed key makes `fireEvent` report `false`.
    const dialog = screen.getByRole("dialog");
    // Focus must land inside the dialog on mount: a key aimed elsewhere never
    // reaches this handler and would stop the turn instead (FR-003).
    expect(document.activeElement).toBe(dialog);
    expect(
      fireEvent.keyDown(document.activeElement as HTMLElement, {
        key: "Escape",
      }),
    ).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("leaves the global Escape command alone once it consumes the key", () => {
    const run = vi.fn();
    const stop: ShortcutCommand = {
      id: "session.stop",
      scope: "global",
      defaultBindings: [{ key: "Escape" }],
      labelKey: "停止生成",
      categoryKey: "会话",
      run,
    };
    render(
      <ShortcutProvider commands={[stop]}>
        <ElicitationDialog
          request={request}
          onSubmit={onSubmit}
          onDecline={onDecline}
          onCancel={onCancel}
        />
      </ShortcutProvider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    expect(
      fireEvent.keyDown(document.activeElement as HTMLElement, {
        key: "Escape",
      }),
    ).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("warns about unsupported field types without crashing", () => {
    const unsupported = {
      mode: "form",
      sessionId: "s1",
      message: "文件",
      requestedSchema: {
        type: "object",
        properties: { path: { type: "file", title: "文件" } },
      },
    } as never;

    render(
      <ElicitationDialog
        request={unsupported}
        onSubmit={onSubmit}
        onDecline={onDecline}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText("不支持的表单类型：file")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();
  });

  it("explains url-mode elicitations", () => {
    render(
      <ElicitationDialog
        request={{ mode: "url", sessionId: "s1", message: "打开链接" } as never}
        onSubmit={onSubmit}
        onDecline={onDecline}
        onCancel={onCancel}
      />,
    );

    expect(
      screen.getByText("该表单需要在浏览器中完成，当前版本暂不支持"),
    ).toBeInTheDocument();
  });
});
