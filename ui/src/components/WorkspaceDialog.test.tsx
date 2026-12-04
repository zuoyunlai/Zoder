import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WorkspaceDialog } from "./WorkspaceDialog";

describe("WorkspaceDialog", () => {
  afterEach(cleanup);

  it("submits the typed path", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <WorkspaceDialog
        open
        initialPath="C:\\old"
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText("工作区路径"), {
      target: { value: "G:\\rustcode" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("G:\\rustcode", false),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("creates a project in create mode", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <WorkspaceDialog
        open
        mode="create"
        initialPath=""
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByText("新建项目")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("工作区路径"), {
      target: { value: "G:\\new-project" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("G:\\new-project", true),
    );
  });

  it("shows the validation error and stays open", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("路径不存在"));
    const onClose = vi.fn();
    render(
      <WorkspaceDialog
        open
        initialPath=""
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText("工作区路径"), {
      target: { value: "Z:\\missing" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("路径不存在");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(
      <WorkspaceDialog
        open
        initialPath=""
        onClose={onClose}
        onSubmit={() => Promise.resolve()}
      />,
    );

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
