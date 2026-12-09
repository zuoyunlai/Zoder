# 归档管理一期（2026-12-09）

## 意图

Zoder 目前有两套互不相通的归档：会话归档走后端 `_meta.archivedAt`，工作区归档只存在本地 `localStorage`。归档后的会话和工作区散落在侧栏两个折叠区里，查找和清理都不方便；归档工作区下的会话还会完全消失。

一期只做「看得见、管得了」：新增一个归档管理弹层，不改 sidecar 的归档语义。

## 目标

- 侧栏新增「管理归档…」入口，仅在有归档项时出现。
- 弹层分「会话」「工作区」两组，支持搜索和单条操作。
- 会话组的数据源包含归档工作区下的会话，并标注“所在工作区已归档”。
- 修正删除工作区时与实际隐藏语义不符的提示文案。
- 纯 UI 改动：不碰 Rust、不碰 `patches/goose/`。

## 非目标

- 不做批量选择、批量恢复/删除（二期）。
- 不做失效路径检测、归档时间排序（二期）。
- 不统一两种归档的数据模型，不新增 ACP 方法或后端字段。
- 不改变「归档工作区会隐藏其下所有会话」的现有行为。

## 现状依据

- 会话归档：`archiveSession` → ACP `conn.archiveSession`，标记写入 `session._meta.archivedAt`（`ui/src/state/store.ts:1640`）。
- 工作区归档：仅写入本地存储（`ui/src/workspace.ts:42`），并按其路径过滤 `visibleSessions`（`ui/src/App.tsx:1646`）。
- 侧栏把 `visibleSessions` 传给 `SessionList`，所以归档工作区下的会话（包括已归档会话）当前完全不可见。
- 归档会话折叠区与归档工作区折叠区分别在 `ui/src/components/SessionList.tsx:691`、`:757`。

## 设计

### 入口

`SessionList` 增加可选 prop `onManageArchives?: () => void`。当 `archivedSessions.length > 0 || archivedWorkspaces.length > 0` 时，在两个折叠区之后渲染一行「管理归档…」按钮，点击调用该回调。保留现有折叠区的单条快捷操作不变。

### 新模块 `ui/src/sessionArchive.ts`

- `isArchived(session)`：从 `SessionList.tsx:86` 移出，两个组件共用，避免判定逻辑漂移。
- `formatSessionTime(value)`：从 `SessionList.tsx:74` 移出，供弹层复用。
- `SessionList` 改为从这里导入，行为不变。

### 弹层 `ui/src/components/ArchiveManager.tsx`

```ts
export interface ArchiveManagerProps {
  open: boolean;
  onClose: () => void;
  sessions: SessionInfo[];          // App 传入全部会话，不做工作区过滤
  projects: Project[];
  archivedWorkspaces: string[];     // 已归一化路径
  onOpenSession: (session: SessionInfo) => void;
  onUnarchiveSession: (session: SessionInfo) => void;
  onDeleteSession: (session: SessionInfo) => void;
  onUnarchiveWorkspace: (path: string) => void;
}
```

结构与 `NewProjectDialog` 一致：`fixed inset-0` 遮罩、`role="dialog"`、`aria-modal="true"`、Escape 关闭、打开时聚焦搜索框。

- **搜索**：本地大小写不敏感子串匹配。会话匹配标题或工作区名；工作区匹配名称或路径。无匹配时显示「未找到匹配的归档」。
- **会话组**：`sessions.filter(isArchived)`，按 `updatedAt` 倒序。每行显示标题、工作区名（`projectForPath` 找不到时用 `workspaceName(cwd)`）、更新时间，操作：
  - 打开 → `onOpenSession`
  - 恢复 → `onUnarchiveSession`
  - 删除 → `onDeleteSession`（沿用 App 现有二次确认，永久删除）
  - 若 `isWorkspaceArchived(session.cwd, archivedWorkspaces)`：显示「所在工作区已归档」标签，禁用“恢复”并给出原因标题，只保留“打开”和“删除”。避免用户点了恢复却仍在侧栏看不到会话。
- **工作区组**：`archivedWorkspaces` 按名称排序。每行显示名称、完整路径、名下会话数（全部 `sessions` 中归一化 `cwd` 相等的数量），操作为“恢复工作区” → `onUnarchiveWorkspace`。一期不做“移除记录”。
- **空态**：某组为空时显示「暂无归档会话」/「暂无归档工作区」；两组都为空时仍可用搜索框之外的关闭按钮退出。

### App 接线

- `App.tsx` 增加 `archiveManagerOpen` 状态和 `onOpenArchives` 回调，传给 `SessionList`。
- 渲染 `<ArchiveManager>`，传 `sessions={sessions}`（全部会话，而不是 `visibleSessions`）。
- `onOpenSession` 复用 `openSessionInProject`：其内部会切换工作区并补建 project（`ui/src/App.tsx:1384`），因此归档工作区下的会话也能打开。
- `onUnarchiveSession` → `unarchiveSession`；`onDeleteSession` → `confirmDelete`；`onUnarchiveWorkspace` → `unarchiveWorkspace`。

### 文案修正

删除工作区确认框当前写“会话会一并归档”，实际只是随工作区隐藏。改为“删除工作区“{name}”？不会删除磁盘文件，会话会随工作区隐藏。”同步英文。

### i18n

新增中文键并在 `ui/src/i18n.ts` 成对补英文：

- 管理归档… / Manage archives…
- 归档管理 / Archive manager
- 搜索归档… / Search archives…
- 暂无归档会话 / No archived chats
- 暂无归档工作区 / No archived workspaces
- 未找到匹配的归档 / No matching archives
- 所在工作区已归档 / Its workspace is archived
- 恢复工作区后此会话才会重新出现 / Restore the workspace to make this chat visible again
- 打开 / Open（若已有则复用）
- 名下 {count} 个会话 / {count} chats

复用已有的 恢复/删除/恢复工作区/取消 等键。

## 替代方案

- **只加批量操作（未采用）**：成本最低，但入口仍分散，且看不到归档工作区下的已归档会话。
- **统一数据模型（未采用）**：工作区归档也落到后端，可跨设备同步，但要动 sidecar/patch 和迁移，超出“按现状”的一期范围。

## 验证

- `npm --prefix ui test -- --run`
- `npm --prefix ui run build`
- `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`

测试覆盖：

- `sessionArchive.test.ts`：归档判定与时间格式化。
- `ArchiveManager.test.tsx`：只展示归档会话、搜索过滤、打开/恢复/删除回调、归档工作区下会话的恢复禁用与标签、工作区会话数、空态。
- `SessionList.test.tsx`：有归档项时出现入口并触发回调。
