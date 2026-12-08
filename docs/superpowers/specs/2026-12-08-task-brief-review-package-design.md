# Task brief 与 review package（2026-12-08）

## 背景与意图

SDD 账本已经落在 `.zoder/sdd/ledger.json`，UI 能显示任务状态和审查结论；但实现者仍需要整份计划，审查者拿到的是主上下文里的 diff。两条都会在长会话里稀释注意力，且压缩后不可恢复。

本次补两件文件化产物：

- **task brief**：单个任务的简报文件，派发实现者时只给文件路径。
- **review package**：由应用从 git 生成 commit 列表、stat 和完整 diff 的文件，审查者只读该文件。

## 目标

- 账本任务可携带 `brief` 路径；UI 能查看简报内容。
- 账本任务有 `base` / `head` 时，可在 UI 一键生成 review package。
- review package 由 Rust 命令生成，diff 不进入主上下文，并有大小上限。
- `SubagentPanel` 显示账本任务与审查结论，和子代理进度并列。

## 非目标

- 不做 UI 驱动的子代理编排循环（自动派发实现者/审查者、自动 fix loop）。
- 不自动重写 `ledger.json`；账本仍由模型维护。
- 不把 `.zoder/` 下的文件提交到 git（该目录已忽略）。

## 约束

- 只支持 Windows x64；命令注册在 `main.rs`，路径必须限制在工作区内。
- git 参数逐个传递，不经 shell；`base` / `head` 只接受 4–40 位十六进制 commit id。
- review package 的 diff 上限 256 KiB，超出时截断并写入标记。
- 用户可见文案走 `ui/src/i18n.ts`，中英文成对添加。

## 方案

选 B（应用生成 review package），而不是纯技能约定或全 UI 编排：

- 纯约定让模型自己 `git diff > file`，格式、截断和错误处理都不稳定。
- 全 UI 编排超出本次范围，先把文件产物和查看入口做扎实。

## 设计

### 文件约定

| 文件 | 生成者 | 说明 |
|---|---|---|
| `.zoder/sdd/tasks/<id>.brief.md` | 模型 | 单个任务的目标、文件、接口、验收与验证命令 |
| `.zoder/sdd/reviews/<id>.review.md` | 应用 | commit 列表、`--stat`、完整 diff（限长） |

账本任务新增可选字段 `brief`（相对工作区路径）。`parseLedger` 只读取已知字段，旧账本保持兼容。

### Rust 命令

`write_review_package(workspace, taskId, base, head)`：

1. 校验工作区存在、`base` / `head` 为十六进制 commit id。
2. 用 `git log --format=%h %s`、`git diff --stat`、`git diff --no-color` 生成内容。
3. 任务 id 过滤为 `[A-Za-z0-9._-]`，其余替换为 `-`；写入 `reviews/<safe>.review.md`。
4. 返回 `{ path, bytes, truncated }`。

实现放在 `apps/desktop/src-tauri/src/review_package.rs`，纯函数负责拼装内容，便于用临时 git 仓库测试。

### UI

- `TaskLedger`：有 `brief` 时显示“查看简报”，读取并展开内容；有 `base` 与 `head` 时显示“生成审查包”，调用命令并显示路径与截断提示。
- `SubagentPanel`：读取同一账本，在子代理进度下方显示“SDD 任务”摘要（状态点、标题、审查结论）。

### 技能

更新内置 `sdd` 与 `plan` 技能文本：

- 派发实现者前写 brief，派发提示只引用路径。
- 实现完成后把 `base` / `head` 写进账本，用应用的“生成审查包”产出文件，再派发审查者。
- 审查结论写回账本的 `review` 字段。

## 验证

- Rust：`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test`（含新命令的 git 仓库测试）。
- UI：`npm --prefix ui test -- --run`、`npm --prefix ui run build`。
- 补丁：`scripts/build-goose.ps1` + `scripts/test-goose-patches.ps1 -Full`。
- 收尾：`scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`。

## 留给实现者的决定

- brief 的具体字段顺序与措辞由技能文本决定，应用不解析其内容。
- review package 的标题与分隔符可按现有 Markdown 风格微调，不影响调用方。
