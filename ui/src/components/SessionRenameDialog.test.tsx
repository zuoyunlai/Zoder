import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  
  screen,
  waitFor,
} from "@testing-library/react";
import { SessionRenameDialog } from "./SessionRenameDialog";

import { renderWithShortcuts as render } from "../test-utils";

describe("SessionRenameDialog", () => {
  afterEach(cleanup);

  it("submits a trimmed title and closes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <SessionRenameDialog
        open
        initialTitle="旧名称"
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText("会话名称"), {
      target: { value: "  新名称  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("新名称"));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows backend errors and stays open", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("重命名失败"));
    const onClose = vi.fn();
    render(
      <SessionRenameDialog
        open
        initialTitle="旧名称"
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText("会话名称"), {
      target: { value: "新名称" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("重命名失败");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("restores focus to the opener when closed", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const view = render(
      <SessionRenameDialog
        open
        initialTitle="旧名称"
        onClose={() => {}}
        onSubmit={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("dialog").contains(document.activeElement),
    ).toBe(true);
    view.rerender(
      <SessionRenameDialog
        open={false}
        initialTitle="旧名称"
        onClose={() => {}}
        onSubmit={vi.fn()}
      />,
    );
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("closes on Escape and consumes the key", () => {
    const onClose = vi.fn();
    render(
      <SessionRenameDialog
        open
        initialTitle="旧名称"
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("disables save while the title is unchanged", () => {
    render(
      <SessionRenameDialog
        open
        initialTitle="旧名称"
        onClose={() => {}}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("会话名称"), {
      target: { value: "新名称" },
    });
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();

    fireEvent.change(screen.getByLabelText("会话名称"), {
      target: { value: "  旧名称  " },
    });
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("rejects an empty title", async () => {
    const onSubmit = vi.fn();
    render(
      <SessionRenameDialog
        open
        initialTitle="旧名称"
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText("会话名称"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("请输入会话名称");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
