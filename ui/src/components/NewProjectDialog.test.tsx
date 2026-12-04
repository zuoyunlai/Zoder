import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NewProjectDialog } from "./NewProjectDialog";

describe("NewProjectDialog", () => {
  afterEach(cleanup);

  it("derives the name from the folder and submits", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <NewProjectDialog open onClose={onClose} onSubmit={onSubmit} />,
    );

    fireEvent.change(screen.getByLabelText("项目目录"), {
      target: { value: "G:\\projects\\demo" },
    });
    expect(screen.getByLabelText("项目名称")).toHaveValue("demo");

    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("demo", "G:\\projects\\demo"),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps a custom name", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <NewProjectDialog open onClose={() => {}} onSubmit={onSubmit} />,
    );

    fireEvent.change(screen.getByLabelText("项目名称"), {
      target: { value: "自定义项目" },
    });
    fireEvent.change(screen.getByLabelText("项目目录"), {
      target: { value: "G:\\projects\\demo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("自定义项目", "G:\\projects\\demo"),
    );
  });

  it("requires a directory", async () => {
    const onSubmit = vi.fn();
    render(
      <NewProjectDialog open onClose={() => {}} onSubmit={onSubmit} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("请输入项目目录");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
