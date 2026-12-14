import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { REMOTE_UNAVAILABLE_TEXT } from "../i18n";
import { useAppStore } from "../state/store";
import { FilePreview } from "./FilePreview";

/**
 * FilePreview contributes a `dialog` entry through `useShortcutScope`, which requires
 * a provider; `commands={[]}` is enough because the entry carries its own `onEscape`
 * and `isEnabled`.
 */
function renderPreview(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

describe("FilePreview", () => {
  afterEach(cleanup);

  it("shows the path and content and closes", () => {
    const onClose = vi.fn();
    renderPreview(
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
    renderPreview(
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

  it("renders SVG as an image and never as an executable document", () => {
    const svg =
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4=";
    const { container } = renderPreview(
      <FilePreview
        path="icon.svg"
        content=""
        image={svg}
        onClose={() => {}}
      />,
    );

    const img = screen.getByRole("img", { name: "icon.svg" });
    expect(img.tagName).toBe("IMG");
    expect(img).toHaveAttribute("src", svg);
    expect(container.querySelector("iframe, object, embed, script")).toBeNull();
  });

  it("keeps later previews working after an image failure", () => {
    const { rerender } = renderPreview(
      <FilePreview
        path="bad.heic"
        content=""
        image="data:image/heic;base64,AAAA"
        onClose={() => {}}
      />,
    );
    fireEvent.error(screen.getByRole("img", { name: "bad.heic" }));
    expect(screen.getByText(/无法显示/)).toBeInTheDocument();

    rerender(
      <ShortcutProvider commands={[]}>
        <FilePreview
          path="good.png"
          content=""
          image="data:image/png;base64,BBBB"
          onClose={() => {}}
        />
      </ShortcutProvider>,
    );

    expect(screen.getByRole("img", { name: "good.png" })).toHaveAttribute(
      "src",
      "data:image/png;base64,BBBB",
    );
  });

  it("zooms an image and closes with Escape", () => {
    renderPreview(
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

  it("explains when the image cannot be decoded", () => {
    renderPreview(
      <FilePreview
        path="shot.heic"
        content=""
        image="data:image/heic;base64,AAAA"
        workspace="G:/proj"
        onClose={() => {}}
      />,
    );

    fireEvent.error(screen.getByRole("img", { name: "shot.heic" }));

    expect(screen.getByText(/无法显示/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "用系统默认程序打开" }),
    ).toBeInTheDocument();
  });

  it("shows file info when no preview can render the file", () => {
    renderPreview(
      <FilePreview
        path="doc.pdf"
        content=""
        meta={{
          path: "doc.pdf",
          mime: "application/pdf",
          kind: "binary",
          size: 2048,
          mtimeMs: 1,
        }}
        workspace="G:/proj"
        onClose={() => {}}
      />,
    );

    expect(screen.getByText(/暂不支持预览/)).toBeInTheDocument();
    expect(screen.getByText(/2\.0 KB/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "用系统默认程序打开" }),
    ).toBeInTheDocument();
  });

  it("renders html in a sandboxed frame", () => {
    const { container } = renderPreview(
      <FilePreview
        path="app.html"
        content=""
        url="http://127.0.0.1:9999/ticket/"
        meta={{
          path: "app.html",
          mime: "text/html",
          kind: "html",
          size: 2048,
          mtimeMs: 1,
        }}
        workspace="G:/proj"
        onClose={() => {}}
      />,
    );

    const frame = container.querySelector("iframe");
    expect(frame).toHaveAttribute("src", "http://127.0.0.1:9999/ticket/");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  });

  it("renders a PDF with the system viewer", () => {
    const { container } = renderPreview(
      <FilePreview
        path="doc.pdf"
        content=""
        url="http://asset.localhost/doc.pdf"
        meta={{
          path: "doc.pdf",
          mime: "application/pdf",
          kind: "pdf",
          size: 2048,
          mtimeMs: 1,
        }}
        workspace="G:/proj"
        onClose={() => {}}
      />,
    );

    expect(container.querySelector("iframe")).toHaveAttribute(
      "src",
      "http://asset.localhost/doc.pdf",
    );
  });

  it("renders audio with controls", () => {
    const { container } = renderPreview(
      <FilePreview
        path="song.mp3"
        content=""
        url="http://asset.localhost/song.mp3"
        meta={{
          path: "song.mp3",
          mime: "audio/mpeg",
          kind: "audio",
          size: 4096,
          mtimeMs: 1,
        }}
        workspace="G:/proj"
        onClose={() => {}}
      />,
    );

    const audio = container.querySelector("audio");
    expect(audio).toHaveAttribute("src", "http://asset.localhost/song.mp3");
    expect(audio).toHaveAttribute("controls");
  });

  it("renders video with controls", () => {
    const { container } = renderPreview(
      <FilePreview
        path="clip.mp4"
        content=""
        url="http://asset.localhost/clip.mp4"
        meta={{
          path: "clip.mp4",
          mime: "video/mp4",
          kind: "video",
          size: 8192,
          mtimeMs: 1,
        }}
        workspace="G:/proj"
        onClose={() => {}}
      />,
    );

    const video = container.querySelector("video");
    expect(video).toHaveAttribute("src", "http://asset.localhost/clip.mp4");
    expect(video).toHaveAttribute("controls");
  });

  it("copies the whole file content", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPreview(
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
    renderPreview(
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
    renderPreview(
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
    renderPreview(
      <FilePreview path="a.txt" content={"first\nsecond"} onClose={() => {}} />,
    );

    expect(screen.getByText("1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "行号" }));
    expect(screen.queryByText("1")).not.toBeInTheDocument();
  });

  it("edits and saves content", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderPreview(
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
    renderPreview(
      <FilePreview
        path="README.md"
        content={"# 标题\n\n**加粗**"}
        markdownPreview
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

  it("maps a markdown preview selection to source lines", () => {
    const onAttachSelection = vi.fn();
    renderPreview(
      <FilePreview
        path="README.md"
        content={"# 标题\n\n第一段\n\n第二段"}
        markdownPreview
        onClose={() => {}}
        onAttachSelection={onAttachSelection}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    const paragraph = screen.getByText("第一段");
    expect(paragraph.closest("[data-line]")).toHaveAttribute("data-line", "3");

    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.mouseUp(paragraph);
    fireEvent.click(screen.getByRole("button", { name: "添加选区" }));

    expect(onAttachSelection).toHaveBeenCalledWith({
      text: "第一段",
      startLine: 3,
      endLine: 3,
    });
  });

  it("does not infer a markdown preview from the file name", () => {
    renderPreview(
      <FilePreview path="README.md" content="# 标题" onClose={() => {}} />,
    );

    expect(
      screen.queryByRole("button", { name: "预览" }),
    ).not.toBeInTheDocument();
  });

  it("offers no markdown preview for plain files", () => {
    renderPreview(
      <FilePreview path="a.txt" content="plain" onClose={() => {}} />,
    );

    expect(
      screen.queryByRole("button", { name: "预览" }),
    ).not.toBeInTheDocument();
  });

  it("saves with Ctrl+S while editing", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderPreview(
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
    renderPreview(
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
    const { container } = renderPreview(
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

  it("finds matches beyond the collapsed preview", async () => {
    const lines = Array.from({ length: 600 }, (_, index) =>
      index === 549 ? "needle here" : `line ${index}`,
    );
    const { container } = renderPreview(
      <FilePreview
        path="big.txt"
        content={lines.join("\n")}
        onClose={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "在文件中查找" }));
    fireEvent.change(screen.getByLabelText("查找内容"), {
      target: { value: "needle" },
    });

    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        container.querySelector('mark[data-find-active="true"]'),
      ).not.toBeNull(),
    );
    expect(container.textContent).toContain("needle here");
  });

  it("jumps to a line number", () => {
    const lines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);
    renderPreview(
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
    renderPreview(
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
    renderPreview(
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
    renderPreview(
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
    renderPreview(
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
    renderPreview(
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
    renderPreview(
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
    renderPreview(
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

  it("disables editing and shows reason in remote scope", () => {
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      renderPreview(
        <FilePreview
          path="README.md"
          content={"hello\nworld"}
          onClose={() => {}}
          onSave={vi.fn()}
        />,
      );

      const editButton = screen.getByRole("button", { name: "编辑" });
      expect(editButton).toBeDisabled();
      expect(editButton).toHaveAttribute(
        "title",
        REMOTE_UNAVAILABLE_TEXT,
      );
      // The visible line names the thing that is actually unavailable. It used to
      // repeat the blanket "此功能不可用", which became false copy the moment a
      // remote body renders — browsing works here, only the write path does not.
      expect(
        screen.getByRole("status"),
      ).toHaveTextContent("远程文件为只读浏览，编辑与保存不可用");
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });
});
