import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

import { SpecPanel } from "./SpecPanel";

const PRODUCT = [
  "# Demo",
  "- 状态：已实现",
  "## 目标",
  "- 让用户导出",
  "## 功能需求",
  "- **FR-001**：系统必须导出 Markdown。",
  "- **FR-002**：系统必须导出 HTML。",
  "## 验收标准",
  "- **AC-001**（FR-001）：点击导出后生成文件。",
  "## 成功标准",
  "- **SC-001**：100% 的导出成功。",
  "## 不变量",
  "- 不修改源文件。",
  "## 假设",
  "- 用户有写权限。",
].join("\n");

const TECH = [
  "# Demo — Tech",
  "## 宪法检查",
  "- [x] I. 规格先行。",
  "- [ ] II. 验证门禁。",
  "## 复杂度跟踪",
  "无。",
].join("\n");

const TASKS = [
  "# Demo — Tasks",
  "## Phase 1: Setup",
  "- [x] T001 [FR-001] 创建导出模块",
  "- [ ] T002 [P] [FR-002] 创建 HTML 导出",
  "## Phase 2: 收敛",
  "- [ ] T003 [FR-002] 补齐错误处理",
].join("\n");

function mockFiles(files: Record<string, string | null>) {
  invokeMock.mockImplementation(async (command, args) => {
    if (command !== "read_workspace_file") return null;
    const relative = (args as { relative?: string } | undefined)?.relative ?? "";
    return files[relative] ?? null;
  });
}

const onOpenFile = vi.fn();

beforeEach(() => {
  invokeMock.mockReset();
  onOpenFile.mockReset();
});

afterEach(cleanup);

describe("SpecPanel", () => {
  it("renders product requirements and coverage", async () => {
    mockFiles({
      "docs/specs/demo/PRODUCT.md": PRODUCT,
      "docs/specs/demo/TECH.md": TECH,
      "docs/specs/demo/TASKS.md": TASKS,
    });

    render(
      <SpecPanel
        workspace="G:/repo"
        specId="demo"
        selectedFile="docs/specs/demo/PRODUCT.md"
        fileContent={PRODUCT}
        onOpenFile={onOpenFile}
      />,
    );

    expect(await screen.findByText("系统必须导出 Markdown。")).toBeInTheDocument();
    expect(screen.getByText("已实现")).toBeInTheDocument();
    expect(screen.getByText("由 AC-001 覆盖")).toBeInTheDocument();
    expect(screen.getByText("未被验收覆盖")).toBeInTheDocument();
    expect(screen.getByText("- 让用户导出")).toBeInTheDocument();

    fireEvent.click(screen.getByText("系统必须导出 Markdown。"));
    expect(onOpenFile).toHaveBeenCalledWith(
      "docs/specs/demo/PRODUCT.md",
      6,
    );
  });

  it("shows constitution status and unchecked items", async () => {
    mockFiles({
      "docs/specs/demo/PRODUCT.md": PRODUCT,
      "docs/specs/demo/TECH.md": TECH,
      "docs/specs/demo/TASKS.md": TASKS,
    });

    render(
      <SpecPanel
        workspace="G:/repo"
        specId="demo"
        selectedFile="docs/specs/demo/PRODUCT.md"
        fileContent={PRODUCT}
        onOpenFile={onOpenFile}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "TECH" }));

    expect(screen.getByText("通过 1/2")).toBeInTheDocument();
    expect(screen.getByText("II. 验证门禁。")).toBeInTheDocument();
    expect(screen.getByText("无。")).toBeInTheDocument();

    fireEvent.click(screen.getByText("II. 验证门禁。"));
    expect(onOpenFile).toHaveBeenCalledWith("docs/specs/demo/TECH.md", 4);
  });

  it("shows task progress and phases", async () => {
    mockFiles({
      "docs/specs/demo/PRODUCT.md": PRODUCT,
      "docs/specs/demo/TECH.md": TECH,
      "docs/specs/demo/TASKS.md": TASKS,
    });

    render(
      <SpecPanel
        workspace="G:/repo"
        specId="demo"
        selectedFile="docs/specs/demo/TASKS.md"
        fileContent={TASKS}
        onOpenFile={onOpenFile}
      />,
    );

    expect(await screen.findByText("已完成 1/3")).toBeInTheDocument();
    expect(screen.getByText("Phase 1: Setup")).toBeInTheDocument();
    expect(screen.getByText("Phase 2: 收敛")).toBeInTheDocument();

    fireEvent.click(screen.getByText("创建导出模块"));
    expect(onOpenFile).toHaveBeenCalledWith("docs/specs/demo/TASKS.md", 3);
  });

  it("shows an empty state when the spec is missing", async () => {
    mockFiles({
      "docs/specs/demo/PRODUCT.md": null,
      "docs/specs/demo/TECH.md": null,
      "docs/specs/demo/TASKS.md": null,
    });

    render(
      <SpecPanel
        workspace="G:/repo"
        specId="missing"
        selectedFile="docs/specs/missing/PRODUCT.md"
        fileContent={null}
        onOpenFile={onOpenFile}
      />,
    );

    expect(await screen.findByText("未找到规格文件")).toBeInTheDocument();
  });
});
