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

  it("renders images without editing controls", () => {
    render(
      <FilePreview
        path="shot.png"
        content=""
        image="data:image/png;base64,AAAA"
        onClose={() => {}}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByRole("img", { name: "shot.png" })).toHaveAttribute(
      "src",
      "data:image/png;base64,AAAA",
    );
    expect(
      screen.queryByRole("button", { name: "编辑" }),
    ).not.toBeInTheDocument();
  });

  it("zooms an image and closes with Escape", () => {
    render(
      <FilePreview
        path="shot.png"
        content=""
        image="data:image/png;base64,AAAA"
        onClose={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("copies the whole file content", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <FilePreview path="a.txt" content="hello world" onClose={() => {}} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制内容" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("hello world"));
  });

  it("copies the full workspace path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <FilePreview
        path="src/a.ts"
        content="x"
        workspace="G:/proj"
        onClose={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制路径" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("G:/proj/src/a.ts"),
    );
    expect(
      screen.getByRole("button", { name: "在文件夹显示" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "用系统默认程序打开" }),
    ).toBeInTheDocument();
  });

  it("warns before closing with unsaved edits", () => {
    const onClose = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <FilePreview
        path="a.txt"
        content="old"
        onClose={onClose}
        onSave={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("文件内容"), {
      target: { value: "new" },
    });
    expect(screen.getByText("未保存")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(confirm).toHaveBeenCalled();
    expect(screen.getByLabelText("文件内容")).toBeInTheDocument();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("文件内容")).not.toBeInTheDocument();

    confirm.mockRestore();
  });

  it("shows line numbers and lets them be turned off", () => {
    render(
      <FilePreview path="a.txt" content={"first\nsecond"} onClose={() => {}} />,
    );

    expect(screen.getByText("1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "行号" }));
    expect(screen.queryByText("1")).not.toBeInTheDocument();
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

  it("renders markdown files as a preview", () => {
    render(
      <FilePreview
        path="README.md"
        content={"# 标题\n\n**加粗**"}
        onClose={() => {}}
        onSave={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览" }));

    expect(
      screen.getByRole("heading", { name: "标题" }),
    ).toBeInTheDocument();
    expect(screen.getByText("加粗").tagName).toBe("STRONG");
    expect(
      screen.queryByRole("button", { name: "预览" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "原文" }));
    expect(screen.getByText(/# 标题/)).toBeInTheDocument();
  });

  it("offers no markdown preview for plain files", () => {
    render(
      <FilePreview path="a.txt" content="plain" onClose={() => {}} />,
    );

    expect(
      screen.queryByRole("button", { name: "预览" }),
    ).not.toBeInTheDocument();
  });

  it("saves with Ctrl+S while editing", async () => {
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
    fireEvent.keyDown(screen.getByLabelText("文件内容"), {
      key: "s",
      ctrlKey: true,
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledWith("new"));
  });

  it("expands a long file beyond the preview limit", () => {
    const lines = Array.from({ length: 600 }, (_, index) => `line ${index + 1}`);
    render(
      <FilePreview
        path="long.txt"
        content={lines.join("\n")}
        onClose={() => {}}
      />,
    );

    expect(screen.getByText("仅显示前 500 行")).toBeInTheDocument();
    expect(screen.getAllByText(/600 行/).length).toBeGreaterThan(0);
    expect(screen.queryByText("line 600")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));

    expect(screen.getByText("共 600 行")).toBeInTheDocument();
    expect(screen.getByText(/line 600/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.queryByText(/line 600/)).not.toBeInTheDocument();
  });

  it("finds text and cycles through matches", () => {
    const { container } = render(
      <FilePreview
        path="a.txt"
        content={"alpha beta\nALPHA gamma"}
        onClose={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "在文件中查找" }));
    const input = screen.getByLabelText("查找内容");
    fireEvent.change(input, { target: { value: "alpha" } });

    expect(container.querySelectorAll("mark")).toHaveLength(2);
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一个" }));
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByText("ALPHA").closest("mark")).toHaveAttribute(
      "data-find-active",
      "true",
    );

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByLabelText("查找内容")).not.toBeInTheDocument();
  });

  it("jumps to a line number", () => {
    const lines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);
    render(
      <FilePreview
        path="long.txt"
        content={lines.join("\n")}
        onClose={() => {}}
      />,
    );

    fireEvent.change(screen.getByLabelText("跳转到行"), {
      target: { value: "60" },
    });
    fireEvent.keyDown(screen.getByLabelText("跳转到行"), { key: "Enter" });

    const target = screen.getByText("line 60").closest("[data-line]");
    expect(target).toHaveAttribute("data-line", "60");
    expect(target).toHaveClass("bg-amber-500/15");
  });

  it("reveals and highlights an initial line", () => {
    const lines = Array.from({ length: 600 }, (_, index) => `line ${index + 1}`);
    render(
      <FilePreview
        path="long.txt"
        content={lines.join("\n")}
        initialLine={590}
        onClose={() => {}}
      />,
    );

    const target = screen.getByText("line 590").closest("[data-line]");
    expect(target).toHaveAttribute("data-line", "590");
    expect(target).toHaveClass("bg-amber-500/15");
    expect(screen.getByText("共 600 行")).toBeInTheDocument();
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

  it("inserts two spaces with Tab and focuses the editor", () => {
    render(
      <FilePreview
        path="a.txt"
        content="old"
        onClose={() => {}}
        onSave={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const editor = screen.getByLabelText("文件内容") as HTMLTextAreaElement;
    expect(editor).toHaveFocus();

    editor.setSelectionRange(2, 2);
    fireEvent.keyDown(editor, { key: "Tab" });

    expect(editor).toHaveValue("ol  d");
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

  it("attaches an editor selection with its line span", () => {
    const onAttachSelection = vi.fn();
    render(
      <FilePreview
        path="a.txt"
        content={"one\ntwo\nthree"}
        onClose={() => {}}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onAttachSelection={onAttachSelection}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const editor = screen.getByLabelText("文件内容") as HTMLTextAreaElement;
    editor.setSelectionRange(4, 7);
    fireEvent.select(editor);
    fireEvent.click(screen.getByRole("button", { name: "添加选区" }));

    expect(onAttachSelection).toHaveBeenCalledWith({
      text: "two",
      startLine: 2,
      endLine: 2,
    });
  });

  it("attaches a selected line from the read view", () => {
    const onAttachSelection = vi.fn();
    render(
      <FilePreview
        path="a.txt"
        content={"hello\nworld"}
        initialLine={2}
        onClose={() => {}}
        onAttachSelection={onAttachSelection}
      />,
    );

    const line = document.querySelector('[data-line="2"]');
    expect(line).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(line!.lastElementChild!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.mouseUp(line!);
    fireEvent.click(screen.getByRole("button", { name: "添加选区" }));

    expect(onAttachSelection).toHaveBeenCalledWith({
      text: "world",
      startLine: 2,
      endLine: 2,
    });
  });

  it("hides the attach button while nothing is selected", () => {
    render(
      <FilePreview
        path="a.txt"
        content="hello"
        onClose={() => {}}
        onSave={vi.fn()}
        onAttachSelection={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(
      screen.queryByRole("button", { name: "添加选区" }),
    ).not.toBeInTheDocument();
  });
});
