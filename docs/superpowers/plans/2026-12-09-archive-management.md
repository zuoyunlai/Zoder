# 归档管理一期 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 Zoder 增加一个归档管理弹层，统一查看、搜索、恢复和删除已归档会话与归档工作区。

**Architecture:** 一期是纯 UI 改动。抽出共享的归档判定/时间格式化模块；新增 `ArchiveManager` 受控弹层，数据全部由 App 以 props 注入；`SessionList` 只增加一个入口回调；App 负责接线并复用现有 `openSessionInProject`、`unarchiveSession`、`confirmDelete`、`unarchiveWorkspace`。

**Tech Stack:** React + TypeScript、Zustand store、Vitest + Testing Library、Vite/Tauri 2。

**Spec:** `docs/superpowers/specs/2026-12-09-archive-management-design.md`

## Global Constraints

- 仅支持 Windows x64；路径一律通过 `normalizeWorkspacePath` 比较。
- 用户可见文案一律走 `t("中文原文")`；中英文成对写入 `ui/src/i18n.ts`；不得修改 `ui/src/i18n.test.ts` 的校验。
- 不碰 Rust（`apps/desktop/src-tauri/`）、`patches/goose/`、`.build/`、`binaries/`。
- 不改变现有语义：工作区归档仍是本地隐藏；会话永久删除继续走 App 的 `confirmDelete` 二次确认。
- 当前工作区已有无关改动（`ui/src/components/settings/ClaudeAgentSettings.tsx`、`ui/src/components/settings/SkillSettings.tsx`、`ui/src/toolCoverage.*`）。每次提交只 stage 本任务列出的文件，不要带入这些改动。
- 每条提交信息末尾加：`Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`。

## Review Focus

- 同一工作区路径的不同写法（`C:\work\old` 与 `C:/work/old`）必须在会话和工作区两组之间匹配。
- 会话 `cwd` 不属于任何已保存项目时，仍要显示可读的工作区名。
- `updatedAt` 缺失或非法时列表不能崩，排序要稳定。
- 搜索必须大小写不敏感，并同时过滤会话与工作区两组。
- 归档工作区存储里若有重复路径（含大小写差异），列表不能出现重复行或重复 React key。

以上五点都由 Task 2 的测试覆盖。

---

### Task 1: 抽出 `sessionArchive` 共享模块

**Files:**
- Create: `ui/src/sessionArchive.ts`
- Create: `ui/src/sessionArchive.test.ts`
- Modify: `ui/src/components/SessionList.tsx`（删除 74-89 行的本地实现，改为导入）

**Interfaces:**
- Produces: `isArchived(session: SessionInfo): boolean`
- Produces: `formatSessionTime(value?: string | null): string`
- 后续任务从 `ui/src/sessionArchive.ts` 导入这两个函数。

- [ ] **Step 1: 写失败测试**

```ts
// ui/src/sessionArchive.test.ts
import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { formatSessionTime, isArchived } from "./sessionArchive";

describe("sessionArchive", () => {
  it("treats a session with archivedAt as archived", () => {
    expect(
      isArchived({
        sessionId: "s1",
        _meta: { archivedAt: "2026-12-01T00:00:00Z" },
      } as SessionInfo),
    ).toBe(true);
  });

  it("does not treat missing or empty archivedAt as archived", () => {
    expect(isArchived({ sessionId: "s1" } as SessionInfo)).toBe(false);
    expect(
      isArchived({
        sessionId: "s1",
        _meta: { archivedAt: "" },
      } as SessionInfo),
    ).toBe(false);
  });

  it("formats a timestamp for archive rows", () => {
    expect(formatSessionTime("2026-12-03T08:30:00Z")).toMatch(/\d{2}\/\d{2}/);
  });

  it("returns an empty string for missing or invalid timestamps", () => {
    expect(formatSessionTime(null)).toBe("");
    expect(formatSessionTime("not-a-date")).toBe("");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm --prefix ui test -- --run sessionArchive`
Expected: FAIL，报错找不到模块 `./sessionArchive`。

- [ ] **Step 3: 创建模块（原样搬移现有实现）**

```ts
// ui/src/sessionArchive.ts
import type { SessionInfo } from "@agentclientprotocol/sdk";

export function isArchived(session: SessionInfo): boolean {
  const value = session._meta?.archivedAt;
  return typeof value === "string" && value.length > 0;
}

export function formatSessionTime(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
```

- [ ] **Step 4: 让 `SessionList` 使用新模块**

在 `ui/src/components/SessionList.tsx` 顶部加：

```ts
import { formatSessionTime, isArchived } from "../sessionArchive";
```

删除该文件里的本地 `formatTime` 与 `isArchived`（约 74-89 行），并把所有 `formatTime(` 调用替换为 `formatSessionTime(`。`isArchived` 的调用点不变。

- [ ] **Step 5: 跑测试与构建**

Run: `npm --prefix ui test -- --run sessionArchive SessionList`
Expected: PASS。

Run: `npm --prefix ui run build`
Expected: 构建成功。

- [ ] **Step 6: 提交**

```bash
git add ui/src/sessionArchive.ts ui/src/sessionArchive.test.ts ui/src/components/SessionList.tsx
git commit -m "refactor: share archived-session helpers" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 2: 新增 `ArchiveManager` 弹层

**Files:**
- Create: `ui/src/components/ArchiveManager.tsx`
- Create: `ui/src/components/ArchiveManager.test.tsx`
- Modify: `ui/src/i18n.ts`（归档管理相关英文键）

**Interfaces:**
- Consumes: `isArchived`、`formatSessionTime`（Task 1）；`Project`、`projectForPath`（`ui/src/projects.ts`）；`normalizeWorkspacePath`、`workspaceName`（`ui/src/workspace.ts`）；`useT`（`ui/src/i18n.ts`）。
- Produces:

```ts
export interface ArchiveManagerProps {
  open: boolean;
  onClose: () => void;
  sessions: SessionInfo[];
  projects: Project[];
  archivedWorkspaces: string[];
  onOpenSession: (session: SessionInfo) => void;
  onUnarchiveSession: (session: SessionInfo) => void;
  onDeleteSession: (session: SessionInfo) => void;
  onUnarchiveWorkspace: (path: string) => void;
}

export function ArchiveManager(props: ArchiveManagerProps)
```

`open === false` 时返回 `null`。

- [ ] **Step 1: 写失败测试**

```tsx
// ui/src/components/ArchiveManager.test.tsx
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { createProject } from "../projects";
import { ArchiveManager } from "./ArchiveManager";

const projects = [createProject("C:\\work\\one", "One")];
const sessions = [
  {
    sessionId: "a1",
    cwd: "C:\\work\\one",
    title: "Archived A",
    updatedAt: "2026-12-03T08:00:00Z",
    _meta: { archivedAt: "2026-12-04T00:00:00Z" },
  },
  {
    sessionId: "a2",
    cwd: "C:/work/old",
    title: "Archived B",
    updatedAt: "2026-12-02T08:00:00Z",
    _meta: { archivedAt: "2026-12-04T00:00:00Z" },
  },
  {
    sessionId: "a3",
    cwd: "C:\\extra",
    title: "Archived C",
    updatedAt: "not-a-date",
    _meta: { archivedAt: "2026-12-04T00:00:00Z" },
  },
  {
    sessionId: "s1",
    cwd: "C:\\work\\one",
    title: "Active",
    updatedAt: "2026-12-05T08:00:00Z",
  },
] as SessionInfo[];
const archivedWorkspaces = ["C:\\work\\old"];

function renderManager(
  overrides: Partial<ComponentProps<typeof ArchiveManager>> = {},
) {
  const props = {
    open: true,
    onClose: () => {},
    sessions,
    projects,
    archivedWorkspaces,
    onOpenSession: () => {},
    onUnarchiveSession: () => {},
    onDeleteSession: () => {},
    onUnarchiveWorkspace: () => {},
    ...overrides,
  };
  return render(<ArchiveManager {...props} />);
}

describe("ArchiveManager", () => {
  afterEach(cleanup);

  it("lists archived chats only, including chats under archived workspaces", () => {
    renderManager();
    expect(screen.getByText("Archived A")).toBeInTheDocument();
    expect(screen.getByText("Archived B")).toBeInTheDocument();
    expect(screen.getByText("Archived C")).toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
    expect(screen.getByText("extra")).toBeInTheDocument();
  });

  it("filters both groups case-insensitively", () => {
    renderManager();
    const search = screen.getByPlaceholderText("搜索归档…");

    fireEvent.change(search, { target: { value: "archived b" } });
    expect(screen.queryByText("Archived A")).not.toBeInTheDocument();
    expect(screen.getByText("Archived B")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "OLD" } });
    expect(screen.getByLabelText("恢复工作区 old")).toBeInTheDocument();
  });

  it("disables restore for chats whose workspace is archived", () => {
    renderManager();
    expect(screen.getByLabelText("恢复 Archived A")).toBeEnabled();
    expect(screen.getByLabelText("恢复 Archived B")).toBeDisabled();
    expect(screen.getAllByText("所在工作区已归档").length).toBeGreaterThan(0);
  });

  it("opens, restores, and deletes the chosen chat", () => {
    const onOpenSession = vi.fn();
    const onUnarchiveSession = vi.fn();
    const onDeleteSession = vi.fn();
    renderManager({ onOpenSession, onUnarchiveSession, onDeleteSession });

    fireEvent.click(screen.getByLabelText("打开 Archived A"));
    expect(onOpenSession).toHaveBeenCalledWith(sessions[0]);

    fireEvent.click(screen.getByLabelText("恢复 Archived A"));
    expect(onUnarchiveSession).toHaveBeenCalledWith(sessions[0]);

    fireEvent.click(screen.getByLabelText("删除 Archived A"));
    expect(onDeleteSession).toHaveBeenCalledWith(sessions[0]);
  });

  it("shows the chat count and restores a workspace", () => {
    const onUnarchiveWorkspace = vi.fn();
    renderManager({ onUnarchiveWorkspace });

    expect(screen.getByText("名下 1 个会话")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("恢复工作区 old"));
    expect(onUnarchiveWorkspace).toHaveBeenCalledWith("C:\\work\\old");
  });

  it("deduplicates workspace paths that differ only in separators or case", () => {
    renderManager({ archivedWorkspaces: ["C:\\work\\old", "c:/work/old"] });
    expect(screen.getAllByLabelText("恢复工作区 old")).toHaveLength(1);
  });

  it("shows empty states when nothing is archived", () => {
    renderManager({
      sessions: [
        { sessionId: "s1", cwd: "C:\\work\\one", title: "Active" },
      ] as SessionInfo[],
      archivedWorkspaces: [],
    });
    expect(screen.getByText("暂无归档会话")).toBeInTheDocument();
    expect(screen.getByText("暂无归档工作区")).toBeInTheDocument();
  });

  it("closes from the close button", () => {
    const onClose = vi.fn();
    renderManager({ onClose });
    fireEvent.click(screen.getByLabelText("关闭"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm --prefix ui test -- --run ArchiveManager`
Expected: FAIL，报错找不到 `./ArchiveManager`。

- [ ] **Step 3: 实现组件**

按 `NewProjectDialog` 的弹层结构实现：`open=false` 返回 `null`；遮罩 `fixed inset-0 z-50`；`role="dialog"`、`aria-modal="true"`、`aria-labelledby="archive-manager-title"`；Escape 调用 `onClose`。打开时重置搜索词并聚焦搜索框。

确认以下行为，测试按这些行为断言：

- 归档会话：`sessions.filter(isArchived)`，按 `updatedAt` 倒序（用字符串比较，缺失值按 `""`）。
- 归档工作区先去重再展示：以 `normalizeWorkspacePath(path)` 为 key 建 `Map`，保留首次出现的原路径。
- 搜索词 `query.trim().toLowerCase()`。会话 haystack 为 `title + workspaceName(cwd)`；工作区 haystack 为 `name + path`。空搜索不过滤。
- 两组都无匹配且搜索词非空时，只显示 `t("未找到匹配的归档")`；否则分别渲染两组，某组为空时显示 `t("暂无归档会话")` 或 `t("暂无归档工作区")`。
- 会话行：标题、工作区名（`projectForPath(projects, cwd)?.name ?? workspaceName(cwd)`）、`formatSessionTime(updatedAt)`。
- 会话行操作按钮的 `aria-label`：`t("打开 {title}", { title })`、`t("恢复 {title}", { title })`、`t("删除 {title}", { title })`。
- 若 `normalizeWorkspacePath(session.cwd)` 在归档工作区集合中：显示 `t("所在工作区已归档")`，恢复按钮 `disabled`，`title={t("恢复工作区后此会话才会重新出现")}`。
- 工作区行：`workspaceName(path)`、完整路径（放在 `title` 属性里或小字显示）、`t("名下 {count} 个会话", { count })`；操作按钮 `aria-label={t("恢复工作区 {name}", { name })}`，点击传原始路径。
- 关闭按钮 `aria-label={t("关闭")}`。
- 图标使用 lucide 的 `Archive`、`ArchiveRestore`、`MessageSquare`、`Search`、`Trash2`、`X`。

在同一步把英文键加到 `ui/src/i18n.ts` 的 `EN` 对象里（放在现有归档键附近）：

```ts
"管理归档…": "Manage archives…",
"归档管理": "Archive manager",
"搜索归档…": "Search archives…",
"暂无归档会话": "No archived chats",
"暂无归档工作区": "No archived workspaces",
"未找到匹配的归档": "No matching archives",
"所在工作区已归档": "Its workspace is archived",
"恢复工作区后此会话才会重新出现":
  "Restore the workspace to make this chat visible again",
"打开 {title}": "Open {title}",
"名下 {count} 个会话": "{count} chats",
```

- [ ] **Step 4: 跑测试与构建**

Run: `npm --prefix ui test -- --run ArchiveManager i18n`
Expected: PASS。

Run: `npm --prefix ui run build`
Expected: 构建成功。

- [ ] **Step 5: 提交**

```bash
git add ui/src/components/ArchiveManager.tsx ui/src/components/ArchiveManager.test.tsx ui/src/i18n.ts
git commit -m "feat: add archive manager dialog" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 3: 侧栏增加「管理归档…」入口

**Files:**
- Modify: `ui/src/components/SessionList.tsx`（props 与列表底部）
- Modify: `ui/src/components/SessionList.test.tsx`
- Modify: `ui/src/i18n.ts`（新增 `"管理归档…"` 若 Task 2 已加则跳过）

**Interfaces:**
- Produces: `SessionListProps` 新增 `onManageArchives?: () => void`。
- Task 4 通过该 prop 打开弹层。

- [ ] **Step 1: 写失败测试**

在 `ui/src/components/SessionList.test.tsx` 的 `describe("SessionList", ...)` 内追加：

```tsx
it("offers archive management when archived items exist", () => {
  const onManageArchives = vi.fn();
  renderList({
    sessions: [
      {
        sessionId: "s1",
        cwd: "C:\\work\\one",
        title: "Alpha",
        updatedAt: "2026-12-03",
        _meta: { archivedAt: "2026-12-04" },
      },
    ] as SessionInfo[],
    archivedWorkspaces: ["C:\\work\\old"],
    onManageArchives,
  });

  fireEvent.click(screen.getByRole("button", { name: "管理归档…" }));
  expect(onManageArchives).toHaveBeenCalledTimes(1);
});

it("hides archive management when nothing is archived", () => {
  renderList({ onManageArchives: () => {} });
  expect(
    screen.queryByRole("button", { name: "管理归档…" }),
  ).not.toBeInTheDocument();
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm --prefix ui test -- --run SessionList`
Expected: FAIL，找不到按钮「管理归档…」。

- [ ] **Step 3: 实现入口**

在 `SessionListProps` 中加：

```ts
onManageArchives?: () => void;
```

从 props 解构出 `onManageArchives`。在归档工作区折叠区之后、`</ul>` 之前渲染：

```tsx
{onManageArchives &&
(archivedSessions.length > 0 || archivedWorkspaces.length > 0) ? (
  <li className="mb-2 mt-2 border-t border-border pt-2">
    <button
      type="button"
      onClick={onManageArchives}
      className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-sm text-muted-foreground hover:text-foreground"
    >
      <Archive className="h-4 w-4 shrink-0" />
      <span className="truncate">{t("管理归档…")}</span>
    </button>
  </li>
) : null}
```

`Archive` 图标已在该文件导入。若 Task 2 尚未加 `"管理归档…"`，现在加入 `EN`：`"管理归档…": "Manage archives…"`。

- [ ] **Step 4: 跑测试与构建**

Run: `npm --prefix ui test -- --run SessionList i18n`
Expected: PASS。

Run: `npm --prefix ui run build`
Expected: 构建成功。

- [ ] **Step 5: 提交**

```bash
git add ui/src/components/SessionList.tsx ui/src/components/SessionList.test.tsx ui/src/i18n.ts
git commit -m "feat: add archive manager entry to sidebar" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 4: App 接线、文案修正与整体验证

**Files:**
- Modify: `ui/src/App.tsx`（state、SessionList prop、弹层、删除工作区文案）
- Modify: `ui/src/i18n.ts`（删除工作区提示键）

**Interfaces:**
- Consumes: `ArchiveManager` 与 `ArchiveManagerProps`（Task 2）、`onManageArchives`（Task 3）。
- 复用现有函数：`openSessionInProject(session)`、`unarchiveSession(id)`、`confirmDelete(session)`、`unarchiveWorkspace(path)`。

- [ ] **Step 1: 加状态与入口**

在 `const [settingsOpen, setSettingsOpen] = useState(false);`（`ui/src/App.tsx:433`）附近加：

```ts
const [archiveManagerOpen, setArchiveManagerOpen] = useState(false);
```

给 `<SessionList>`（`ui/src/App.tsx:1667`）加：

```tsx
onManageArchives={() => setArchiveManagerOpen(true)}
```

- [ ] **Step 2: 渲染弹层**

在 `<NewProjectDialog ... />`（`ui/src/App.tsx:2370`）附近渲染：

```tsx
<ArchiveManager
  open={archiveManagerOpen}
  onClose={() => setArchiveManagerOpen(false)}
  sessions={sessions}
  projects={projects}
  archivedWorkspaces={archivedWorkspaces}
  onOpenSession={(session) => void openSessionInProject(session)}
  onUnarchiveSession={(session) => void unarchiveSession(session.sessionId)}
  onDeleteSession={(session) => void confirmDelete(session)}
  onUnarchiveWorkspace={unarchiveWorkspace}
/>
```

并在文件顶部加：

```ts
import { ArchiveManager } from "./components/ArchiveManager";
```

注意：`sessions` 用 store 里的全部会话（`ui/src/App.tsx:295`），不是 `visibleSessions`。

- [ ] **Step 3: 修正删除工作区文案**

把 `ui/src/App.tsx:1607` 的确认文案改为：

```ts
t("删除工作区“{name}”？不会删除磁盘文件，会话会随工作区隐藏。", {
  name,
})
```

在 `ui/src/i18n.ts` 把原键替换为：

```ts
"删除工作区“{name}”？不会删除磁盘文件，会话会随工作区隐藏。":
  "Delete workspace \"{name}\"? Files on disk are kept; its chats are hidden with it.",
```

- [ ] **Step 4: 跑完整 UI 验证**

Run: `npm --prefix ui test -- --run`
Expected: 全部 PASS。

Run: `npm --prefix ui run build`
Expected: 构建成功。

- [ ] **Step 5: 跑快速预提交**

Run: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`
Expected: 通过。若脚本要求先关闭正在运行的 Zoder，先关闭再重跑。

- [ ] **Step 6: 提交**

```bash
git add ui/src/App.tsx ui/src/i18n.ts
git commit -m "feat: wire archive manager and clarify workspace deletion" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

App 接线不再新增测试：每条回调都是一行委托，交互行为已由 `ArchiveManager.test.tsx` 与 `SessionList.test.tsx` 覆盖，store 侧归档动作已有测试。
