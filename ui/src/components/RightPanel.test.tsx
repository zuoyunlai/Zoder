import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import { RightPanel } from "./RightPanel";
import { setFeatureEnabled } from "../features";
import { capabilitiesFor } from "../platform/policy";
import { registerRightPanelMode } from "../extensionPoints/rightPanelModes";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";

const entries = [
  { name: "src", path: "src", isDir: true },
  { name: "README.md", path: "README.md", isDir: false },
];

function renderPanel(overrides: Partial<ComponentProps<typeof RightPanel>> = {}) {
  const props = {
    workspace: "G:\\work",
    listDir: async () => ({ entries, truncated: false }),
    selectedFile: null,
    fileContent: null,
    fileError: null,
    onOpenFile: () => {},
    onCloseFile: () => {},
    onClosePanel: () => {},
    desktop: true,
    ...overrides,
  };
  // FilePreview and WorkspaceTree contribute `dialog` entries through
  // `useShortcutScope`, which requires a provider; `commands={[]}` is enough.
  return render(
    <ShortcutProvider commands={[]}>
      <RightPanel {...props} />
    </ShortcutProvider>,
  );
}

describe("RightPanel", () => {
  it("shows a preview iframe when a preview URL is active", () => {
    renderPanel({ previewUrl: "http://127.0.0.1:9999/t/" });

    fireEvent.click(screen.getByRole("button", { name: "预览" }));

    expect(screen.getByTitle("预览")).toHaveAttribute(
      "src",
      "http://127.0.0.1:9999/t/",
    );
  });

  it("explains when no preview is open", () => {
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "预览" }));

    expect(
      screen.getByText("还没有打开预览。在工具输出中点击「预览」开始。"),
    ).toBeInTheDocument();
  });

  it("renders a registered custom mode", () => {
    const dispose = registerRightPanelMode({
      id: "custom.notes",
      point: "rightPanel.mode",
      priority: 100,
      value: {
        id: "notes",
        label: "笔记",
        render: () => <div>自定义面板</div>,
      },
    });

    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "笔记" }));

    expect(screen.getByText("自定义面板")).toBeInTheDocument();
    dispose();
  });


  beforeEach(() => {
    setFeatureEnabled("Preview", true);
    setFeatureEnabled("SymbolIndex", true);
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it("lists files and previews a selected file", async () => {
    const view = renderPanel();

    expect(await screen.findByText("README.md")).toBeInTheDocument();
    expect(screen.getByText("work")).toBeInTheDocument();

    view.rerender(
      <ShortcutProvider commands={[]}>
        <RightPanel
          workspace="G:\\work"
          listDir={async () => ({ entries, truncated: false })}
          selectedFile="README.md"
          fileContent="hello world"
          fileError={null}
          onOpenFile={() => {}}
          onCloseFile={() => {}}
          onClosePanel={() => {}}
          desktop
        />
      </ShortcutProvider>,
    );

    expect(screen.getByText(/hello world/)).toBeInTheDocument();
  });

  it("asks before leaving an edited file", async () => {
    setFeatureEnabled("SymbolIndex", false);
    const onCloseFile = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPanel({
      selectedFile: "README.md",
      fileContent: "hello",
      onSaveFile: async () => {},
      onCloseFile,
    });

    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    fireEvent.change(await screen.findByRole("textbox"), {
      target: { value: "changed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "返回文件列表" }));

    expect(confirm).toHaveBeenCalled();
    expect(onCloseFile).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "返回文件列表" }));
    expect(onCloseFile).toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("uses file metadata to enable the markdown preview", () => {
    renderPanel({
      selectedFile: "README.md",
      fileContent: "# 标题",
      fileMeta: {
        path: "README.md",
        mime: "text/markdown",
        kind: "markdown",
        size: 6,
        mtimeMs: 1,
      },
    });

    expect(screen.getByRole("button", { name: "预览" })).toBeInTheDocument();
  });

  it("attaches a markdown section from the outline", () => {
    const onAttachSection = vi.fn();
    renderPanel({
      selectedFile: "README.md",
      fileContent: "# 标题\n\n## 安装\n\n步骤",
      fileMeta: {
        path: "README.md",
        mime: "text/markdown",
        kind: "markdown",
        size: 20,
        mtimeMs: 1,
      },
      onAttachSection,
    });

    fireEvent.click(screen.getAllByRole("button", { name: "添加本节" })[1]);

    expect(onAttachSection).toHaveBeenCalledWith(
      "README.md",
      expect.objectContaining({ title: "安装", line: 3 }),
    );
  });

  it("passes a media url to the preview", () => {
    const { container } = renderPanel({
      selectedFile: "clip.mp4",
      fileUrl: "http://127.0.0.1:9999/ticket",
      fileMeta: {
        path: "clip.mp4",
        mime: "video/mp4",
        kind: "video",
        size: 1024,
        mtimeMs: 1,
      },
    });

    expect(container.querySelector("video")).toHaveAttribute(
      "src",
      "http://127.0.0.1:9999/ticket",
    );
  });

  it("shows a read error and offers the default app", () => {
    renderPanel({ selectedFile: "README.md", fileError: "无法读取" });
    expect(screen.getByText("无法读取")).toBeInTheDocument();
    const open = screen.getByRole("button", {
      name: "用系统默认程序打开",
    });
    fireEvent.click(open);
    expect(open).toBeInTheDocument();
  });

  it("copies the full path of a search result", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPanel({
      onSearchFiles: vi.fn().mockResolvedValue(["src/main.rs"]),
    });

    fireEvent.change(screen.getByLabelText("搜索文件"), {
      target: { value: "main" },
    });
    await screen.findByText("src/main.rs");

    fireEvent.click(
      screen.getAllByRole("button", { name: "复制路径" })[0],
    );

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("G:\\work\\src/main.rs"),
    );
  });

  it("hides the preview tab when the feature is off", () => {
    setFeatureEnabled("Preview", false);
    renderPanel();

    expect(
      screen.queryByRole("button", { name: "预览" }),
    ).not.toBeInTheDocument();
    setFeatureEnabled("Preview", true);
    setFeatureEnabled("SymbolIndex", true);
  });

  it("degrades file tools when the host has no workspace capabilities", async () => {
    renderPanel({ platform: capabilitiesFor(false) });

    expect(
      await screen.findByText("文件树仅桌面端可用"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("搜索文件")).not.toBeInTheDocument();
  });

  it("hides the symbol tab when the index is disabled", () => {
    setFeatureEnabled("SymbolIndex", false);
    renderPanel();

    expect(
      screen.queryByRole("button", { name: "符号" }),
    ).not.toBeInTheDocument();
    setFeatureEnabled("SymbolIndex", true);
  });

  it("searches symbols from the right panel", async () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "符号" }));
    const input = screen.getByPlaceholderText("搜索符号");
    fireEvent.change(input, { target: { value: "greet" } });

    await waitFor(
      () =>
        expect(invokeMock).toHaveBeenCalledWith(
          "search_symbols",
          expect.objectContaining({ workspace: "G:\\work", query: "greet" }),
        ),
      { timeout: 2000 },
    );
    expect(screen.getByText("没有匹配的符号")).toBeInTheDocument();
  });

  it("searches file contents with line numbers", async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === "search_workspace_contents"
        ? [{ path: "src/main.rs", line: 2, text: "let needle = 1;" }]
        : undefined,
    );
    const onOpenFile = vi.fn();
    const view = renderPanel({ onOpenFile });

    fireEvent.click(screen.getByRole("button", { name: "内容" }));
    fireEvent.change(screen.getByLabelText("搜索文件"), {
      target: { value: "needle" },
    });

    expect(await screen.findByText("src/main.rs:2")).toBeInTheDocument();
    expect(screen.getByText("let needle = 1;")).toBeInTheDocument();
    expect(screen.getByText("1 处匹配")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("search_workspace_contents", {
      workspace: "G:\\work",
      query: "needle",
      limit: 50,
      caseSensitive: false,
    });

    fireEvent.click(screen.getByText("src/main.rs:2"));
    expect(onOpenFile).toHaveBeenCalledWith("src/main.rs");

    view.rerender(
      <ShortcutProvider commands={[]}>
        <RightPanel
          workspace="G:\\work"
          listDir={async () => ({ entries, truncated: false })}
          selectedFile="src/main.rs"
          fileContent={"header\nlet needle = 1;\nfooter"}
          fileError={null}
          onOpenFile={onOpenFile}
          onCloseFile={() => {}}
          onClosePanel={() => {}}
          desktop
        />
      </ShortcutProvider>,
    );

    const line = screen
      .getByText("let needle = 1;")
      .closest("[data-line]");
    expect(line).toHaveAttribute("data-line", "2");
    expect(line).toHaveClass("bg-amber-500/15");
  });

  it("passes the case-sensitivity option", async () => {
    invokeMock.mockResolvedValue([]);
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "内容" }));
    fireEvent.click(screen.getByRole("button", { name: "区分大小写" }));
    fireEvent.change(screen.getByLabelText("搜索文件"), {
      target: { value: "Needle" },
    });

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("search_workspace_contents", {
        workspace: "G:\\work",
        query: "Needle",
        limit: 50,
        caseSensitive: true,
      }),
    );
  });

  it("says so when file contents do not match", async () => {
    invokeMock.mockResolvedValue([]);
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "内容" }));
    fireEvent.change(screen.getByLabelText("搜索文件"), {
      target: { value: "missing" },
    });

    expect(
      await screen.findByText("未找到匹配内容"),
    ).toBeInTheDocument();
  });

  it("searches files and opens a result", async () => {
    const onOpenFile = vi.fn();
    const onSearchFiles = vi
      .fn()
      .mockResolvedValue(["src/main.rs", "src/lib.rs"]);
    renderPanel({ onSearchFiles, onOpenFile });

    fireEvent.change(screen.getByLabelText("搜索文件"), {
      target: { value: "main" },
    });

    expect(await screen.findByText("src/main.rs")).toBeInTheDocument();
    fireEvent.click(screen.getByText("src/main.rs"));
    expect(onOpenFile).toHaveBeenCalledWith("src/main.rs");
  });

  it("opens the first search result with Enter", async () => {
    const onOpenFile = vi.fn();
    renderPanel({
      onOpenFile,
      onSearchFiles: vi.fn().mockResolvedValue(["src/a.ts"]),
    });

    const input = screen.getByLabelText("搜索文件");
    fireEvent.change(input, { target: { value: "a" } });
    await screen.findByText("src/a.ts");
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onOpenFile).toHaveBeenCalledWith("src/a.ts");
  });

  it("opens the first content match with Enter", async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === "search_workspace_contents"
        ? [{ path: "src/main.rs", line: 2, text: "let needle = 1;" }]
        : undefined,
    );
    const onOpenFile = vi.fn();
    renderPanel({ onOpenFile });

    fireEvent.click(screen.getByRole("button", { name: "内容" }));
    const input = screen.getByLabelText("搜索文件");
    fireEvent.change(input, { target: { value: "needle" } });
    await screen.findByText("src/main.rs:2");
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onOpenFile).toHaveBeenCalledWith("src/main.rs");
  });

  it("clears the search from the input", async () => {
    renderPanel({ onSearchFiles: vi.fn().mockResolvedValue(["src/a.ts"]) });

    const input = screen.getByLabelText("搜索文件");
    fireEvent.change(input, { target: { value: "a" } });
    expect(await screen.findByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("1 个文件")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));

    expect(input).toHaveValue("");
    expect(screen.queryByText("src/a.ts")).not.toBeInTheDocument();
  });

  it("shows the spec panel for spec files and toggles back to the file", async () => {
    const product = [
      "# Demo",
      "- 状态：已实现",
      "## 目标",
      "- 让用户导出",
      "## 功能需求",
      "- **FR-001**：系统必须导出 Markdown。",
      "## 验收标准",
      "- **AC-001**（FR-001）：点击导出后生成文件。",
      "## 成功标准",
      "- **SC-001**：100% 的导出成功。",
      "## 不变量",
      "- 不修改源文件。",
      "## 假设",
      "- 用户有写权限。",
    ].join("\n");
    const onOpenFile = vi.fn();
    renderPanel({
      selectedFile: "docs/specs/demo/PRODUCT.md",
      fileContent: product,
      onOpenFile,
    });

    expect(
      await screen.findByText("系统必须导出 Markdown。"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "TECH" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    expect(
      screen.queryByRole("button", { name: "TECH" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "规格" }));
    expect(
      await screen.findByRole("button", { name: "TECH" }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getAllByRole("button", { name: /FR-001/ })[0],
    );
    expect(onOpenFile).toHaveBeenCalledWith("docs/specs/demo/PRODUCT.md");
    expect(
      screen.queryByRole("button", { name: "TECH" }),
    ).not.toBeInTheDocument();
  });
});
