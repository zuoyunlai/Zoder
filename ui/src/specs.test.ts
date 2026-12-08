import { describe, expect, it } from "vitest";
import {
  parseSpec,
  specFileKind,
  specFilePaths,
  specIdFromPath,
} from "./specs";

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

describe("spec paths", () => {
  it("recognizes product, tech and tasks files", () => {
    expect(specIdFromPath("docs/specs/demo/PRODUCT.md")).toBe("demo");
    expect(specIdFromPath("docs\\specs\\demo\\TECH.md")).toBe("demo");
    expect(specIdFromPath("docs/specs/demo/README.md")).toBeNull();
    expect(specIdFromPath(null)).toBeNull();
    expect(specFileKind("docs/specs/demo/TASKS.md")).toBe("tasks");
    expect(specFilePaths("demo").product).toBe("docs/specs/demo/PRODUCT.md");
  });
});

describe("parseSpec", () => {
  it("extracts status, requirements, acceptance and coverage", () => {
    const summary = parseSpec("demo", {
      product: PRODUCT,
      tech: TECH,
      tasks: TASKS,
    });

    expect(summary.status).toBe("已实现");
    expect(summary.product.requirements.map((item) => item.id)).toEqual([
      "FR-001",
      "FR-002",
    ]);
    expect(summary.product.acceptance[0].line).toBe(9);
    expect(summary.product.coverage).toEqual({ "FR-001": ["AC-001"] });
    expect(summary.product.success[0].text).toContain("100%");
    expect(summary.product.goals).toBe("- 让用户导出");
    expect(summary.product.clarifications).toBe(0);
  });

  it("extracts constitution checks and complexity", () => {
    const summary = parseSpec("demo", {
      product: PRODUCT,
      tech: TECH,
      tasks: null,
    });

    expect(summary.tech.constitution.checked).toBe(1);
    expect(summary.tech.constitution.unchecked).toBe(1);
    expect(summary.tech.constitution.items[1].text).toContain("验证门禁");
    expect(summary.tech.complexity).toBe("无。");
  });

  it("groups tasks by phase and counts progress", () => {
    const summary = parseSpec("demo", {
      product: PRODUCT,
      tech: TECH,
      tasks: TASKS,
    });

    expect(summary.tasks.done).toBe(1);
    expect(summary.tasks.total).toBe(3);
    expect(summary.tasks.phases.map((phase) => phase.title)).toEqual([
      "Phase 1: Setup",
      "Phase 2: 收敛",
    ]);
    expect(summary.tasks.phases[0].tasks[1].refs).toEqual(["FR-002"]);
  });

  it("handles missing documents", () => {
    const summary = parseSpec("empty", {
      product: null,
      tech: null,
      tasks: null,
    });

    expect(summary.status).toBeNull();
    expect(summary.product.requirements).toEqual([]);
    expect(summary.tasks.total).toBe(0);
  });
});
