import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FilePreview } from "./FilePreview";

describe("FilePreview", () => {
  afterEach(cleanup);

  it("shows the path and content and closes", () => {
    const onClose = vi.fn();
    render(
      <FilePreview
        path="README.md"
        content={"hello\nworld"}
        onClose={onClose}
      />,
    );

    expect(screen.getByText("README.md")).toBeInTheDocument();
    expect(screen.getByText(/hello/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("edits and saves content", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <FilePreview
        path="a.txt"
        content="old"
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("文件内容"), {
      target: { value: "new" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith("new"));
    expect(screen.getByText("已保存")).toBeInTheDocument();
  });

  it("preserves CRLF line endings", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <FilePreview
        path="a.txt"
        content={"a\r\nb"}
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("文件内容"), {
      target: { value: "a\nc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith("a\r\nc"));
  });

  it("shows save errors and stays in edit mode", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("写入失败"));
    render(
      <FilePreview
        path="a.txt"
        content="old"
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("写入失败");
    expect(screen.getByLabelText("文件内容")).toBeInTheDocument();
  });
});
