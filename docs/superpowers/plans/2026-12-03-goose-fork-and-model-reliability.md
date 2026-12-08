# M2（内置智能体后端 fork 与国产模型可靠性）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 pinned 内置智能体后端 fork 修复 Windows 中文编码与 ACP diff 输出，预置五家国产 provider，并为工具调用增加参数修复与失败降级。

**Architecture:** 不 vendor 上游源码；仓库只保存补丁与构建脚本。`.build/goose` 是 gitignored 的 pinned clone（tag `v1.61.1`），脚本先重置到 tag、按序应用 `patches/goose/*.patch`、构建 `goose-cli`，再原子替换桌面端 sidecar。可靠性补丁改在内置智能体后端的工具解析与回合操作层；客户端只消费 ACP 事件。

**Tech Stack:** 内置智能体后端 1.61.1（Rust）、`RUSTUP_TOOLCHAIN=stable`（本机 1.100.1）、PowerShell 构建脚本、现有 Tauri/React 前端。

**Spec:** `docs/superpowers/specs/2026-12-03-rust-claude-desktop-design.md`（M2）

**计划系列：** Task 1–4 与 Task 8 构成 **Phase A**（fork、工具行为、provider 预置、集成）。Task 5–7 构成 **Phase B**（参数修复、能力画像/降级、多模型评测）；Phase B 需要其余四家 Key 才能完成验收。

## Global Constraints

- Fork 固定 `aaif-goose/goose` tag `v1.61.1`（commit `66a0e6c`）。
- 构建统一使用 `RUSTUP_TOOLCHAIN=stable`；仓库 `rust-toolchain.toml` 固定的 1.99.0 在本机不可下载。
- `.build/` 已 gitignore；不提交上游源码、`target/` 或构建产物。
- 补丁只放 `patches/goose/`，必须能在 pristine tag 上按文件名顺序 `git apply` 成功；构建脚本先 `git reset --hard` 再应用，保证幂等。
- sidecar 替换必须原子：先写临时文件，再 `Move-Item -Force`；不得直接覆盖正在运行的 exe。
- 五家 provider 配置写入隔离的内置智能体后端 home；不写 Key，Key 由环境变量提供。
- 中文编码修补后的验收标准：`Get-Content` 读取无 BOM UTF-8 中文文件不再出现乱码。
- diff 修补后的验收标准：`write`/`edit` 工具完成后，ACP `tool_call_update` 含 `Diff` 内容，客户端 `DiffView` 可见。

## Review Focus

1. **补丁可重复应用**：从干净 tag 重新构建必须成功，不能依赖上一次的修改。测试在 Task 1。
2. **UTF-8 修补的副作用**：`chcp 65001` 不能破坏普通 cmd 管道；PowerShell 预置不能改变命令语义。测试在 Task 2。
3. **diff 正确性**：新建文件无 `oldText`；编辑文件 old/new 完整；失败写入不产生 diff。测试在 Task 3。
4. **sidecar 覆盖**：应用运行中替换二进制要改名/临时文件，避免文件锁与签名问题。测试在 Task 1、8。
5. **provider 配置不覆盖用户修改**：只在文件缺失时写入。测试在 Task 4。

---

## File Structure

```
scripts/
├── build-goose.ps1          # reset → apply patches → build → atomic copy
└── test-goose-patches.ps1   # apply patches + run targeted tests
patches/goose/
├── 0001-windows-utf8-shell.patch
├── 0002-acp-diff-output.patch
└── 0003-tool-argument-repair.patch   # Phase B
apps/desktop/src-tauri/src/goose.rs     # seed five provider configs
ui/src/components/...                   # 已支持 DiffView，无需改
docs/evaluation/m2-matrix.md            # Phase B 评测记录
```

---

## Phase A

### Task 1: 构建与补丁流水线

**Files:**
- Create: `scripts/build-goose.ps1`
- Create: `patches/goose/README.md`
- Create: `patches/goose/.gitkeep`
- Test: 手动执行脚本 + `goose --version`

**Interfaces:**
- Produces: `scripts/build-goose.ps1 [-SkipBuild] [-SkipCopy]`；默认完成 reset、apply、build、copy。
- 产物路径：`apps/desktop/src-tauri/binaries/goose-x86_64-pc-windows-msvc.exe`。

- [ ] **Step 1: 写脚本骨架**

脚本参数：`-SkipBuild`、`-SkipCopy`。变量：`$Tag = "v1.61.1"`、`$Clone = ".build/goose"`、`$PatchDir = "patches/goose"`、`$Target = "apps/desktop/src-tauri/binaries/goose-x86_64-pc-windows-msvc.exe"`。若 clone 不存在则 `git clone --depth 1 --branch $Tag https://github.com/aaif-goose/goose $Clone`。

- [ ] **Step 2: 实现 reset、apply、build、copy**

`git -C $Clone reset --hard $Tag` 与 `git -C $Clone clean -fd`；按名称排序遍历 `$PatchDir/*.patch`，逐个 `git apply --check` 后 `git apply`；设置 `$env:RUSTUP_TOOLCHAIN='stable'`、`$env:CARGO_HTTP_PROXY=''`，执行 `cargo build --release -p goose-cli --bin goose`；把 `target/release/goose.exe` 先复制到 `$Target.tmp`，再 `Move-Item -Force`。

- [ ] **Step 3: 运行脚本验证**

Run: `powershell -File scripts/build-goose.ps1`
Expected: 构建成功，目标 sidecar 存在；`apps/desktop/src-tauri/binaries/goose-x86_64-pc-windows-msvc.exe --version` 输出 `1.61.1`。

- [ ] **Step 4: 提交**

```bash
git add scripts/build-goose.ps1 patches/goose
git commit -m "build: add pinned goose fork build pipeline"
```

---

### Task 2: Windows UTF-8 修补

**Files:**
- Create: `patches/goose/0001-windows-utf8-shell.patch`
- Modify: `.build/goose/crates/goose/src/agents/platform_extensions/developer/shell.rs`（通过补丁）
- Test: 补丁内新增单元测试

**Interfaces:**
- `build_shell_command` 在 Windows 上：
  - `cmd`：命令前加 `chcp 65001 >NUL & `。
  - `powershell`/`pwsh`：命令前加预置 `$PSDefaultParameterValues['Get-Content:Encoding']='utf8'; $PSDefaultParameterValues['Set-Content:Encoding']='utf8'; $PSDefaultParameterValues['Out-File:Encoding']='utf8'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); $OutputEncoding=[Console]::OutputEncoding;`。

- [ ] **Step 1: 生成补丁**

在 `.build/goose` 修改 `build_shell_command`：对 `cmd` 分支构造 `format!("chcp 65001 >NUL & {command_line}")` 传给 `raw_arg`；对 PowerShell 分支把预置与命令拼成一条字符串传给 `-Command`。用 `git diff > ../../patches/goose/0001-windows-utf8-shell.patch` 生成补丁。

- [ ] **Step 2: 补丁内测试**

在 `shell.rs` 的 tests 模块新增 Windows-only 测试：调用 `build_shell_command("Get-Content x.txt", None, None)`，断言 PowerShell 参数包含 `Get-Content:Encoding`，cmd 参数包含 `chcp 65001`。

- [ ] **Step 3: 应用并跑目标测试**

Run: `powershell -File scripts/build-goose.ps1 -SkipBuild`
Run: `cd .build/goose; $env:RUSTUP_TOOLCHAIN='stable'; cargo test -p goose --lib developer::shell -- --nocapture`
Expected: 补丁测试通过。

- [ ] **Step 4: 提交补丁**

```bash
git add patches/goose/0001-windows-utf8-shell.patch
git commit -m "patch: force UTF-8 decoding in Windows shell tools"
```

---

### Task 3: ACP diff 输出修补

**Files:**
- Create: `patches/goose/0002-acp-diff-output.patch`
- Modify: `edit.rs`、`acp/server/tool_calls/conversion.rs`（通过补丁）
- Test: conversion.rs 与 edit.rs 单元测试

**Interfaces:**
- `write`/`edit` 成功时给 `CallToolResult.structured_content` 写入：
  `{ "path": string, "oldText": string|null, "newText": string }`。
- `build_tool_call_content` 检测 `structured_content` 的上述字段，追加 `ToolCallContent::Diff`（字段名以 `agent-client-protocol-schema` 1.9.1 为准）。

- [ ] **Step 1: 修改 edit.rs**

`file_write_with_cwd`：写入前 `fs::read_to_string(&path).ok()` 作为 old；成功后设置 structured content。`file_edit_with_cwd`：使用已读取的 `content` 作为 old、`new_content` 作为 new。失败路径不设置。

- [ ] **Step 2: 修改 conversion.rs**

在 `build_tool_call_content` 里先检查 `result.structured_content`（`serde_json::Value`）；若含 `path` 与 `newText`，构造 ACP diff 并 push；再追加原有文本内容。使用 ACP crate 的 `Diff`/`ToolCallContent::Diff` 类型，编译错误时以 crate 源码为准修正字段名。

- [ ] **Step 3: 补丁内测试**

- edit.rs：写入已有文件后，断言 structured content 的 old/new 正确；新建文件 old 为 null。
- conversion.rs：构造带 diff structured content 的 `ToolResult`，断言输出包含 `ToolCallContent::Diff`。

Run: `cd .build/goose; $env:RUSTUP_TOOLCHAIN='stable'; cargo test -p goose --lib developer::edit acp::server::tool_calls::conversion`

- [ ] **Step 4: 生成补丁并提交**

```bash
git -C .build/goose diff > patches/goose/0002-acp-diff-output.patch
git add patches/goose/0002-acp-diff-output.patch
git commit -m "patch: emit ACP diff content for write and edit tools"
```

---

### Task 4: 五家国产 provider 预置

**Files:**
- Modify: `apps/desktop/src-tauri/src/goose.rs`
- Test: `goose.rs` 内联测试

**Interfaces:**
- `prepare_goose_home` 在缺失时写入五个 JSON：`deepseek.json`、`qwen.json`、`glm.json`、`kimi.json`、`doubao.json`。
- 名称：`rustcode-deepseek`、`rustcode-qwen`、`rustcode-glm`、`rustcode-kimi`、`rustcode-doubao`。
- Key 环境变量：`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`、`ZHIPU_API_KEY`、`MOONSHOT_API_KEY`、`ARK_API_KEY`。
- Base URL：DeepSeek/Qwen/GLM/Kimi 按设计文档；豆包 `https://ark.cn-beijing.volces.com/api/v3/chat/completions`。
- 模型名使用各家当前通用名称；豆包以 `ep-` 接入点占位并在 README 说明。

- [ ] **Step 1: 写失败测试**

断言 `prepare_goose_home` 生成五个文件，解析后 `name`、`api_key_env`、`base_url` 正确；第二次调用不覆盖已修改文件。

- [ ] **Step 2: 实现**

把现有 DeepSeek 常量改为 `PROVIDERS: &[(&str, &str)]` 表，循环写入；默认 `config.yaml` 仍指向 DeepSeek。

- [ ] **Step 3: 运行测试并提交**

Run: `cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: PASS。

```bash
git add apps/desktop/src-tauri/src/goose.rs
git commit -m "feat: seed presets for five domestic providers"
```

---

### Task 8: 集成与验收（Phase A）

**Files:**
- Modify: `README.md`
- Create: `docs/evaluation/m2-acceptance.md`

- [ ] **Step 1: 构建 patched sidecar**

Run: `powershell -File scripts/build-goose.ps1`
Expected: 构建成功并替换 sidecar。

- [ ] **Step 2: 起应用验证 UTF-8**

用 `RUSTCODE_WORKSPACE=G:\rustcode` 启动应用，让内置智能体后端用 `Get-Content` 读取一个无 BOM UTF-8 中文文件；确认输出无乱码。

- [ ] **Step 3: 验证 diff**

让内置智能体后端新建或编辑一个临时文本文件；确认工具卡片出现 diff 路径与增删行。

- [ ] **Step 4: 验证 provider 预置**

检查 `%LOCALAPPDATA%\RustCode\goose-home\Block\goose\config\custom_providers` 下五个 JSON 存在；DeepSeek 会话仍可用。

- [ ] **Step 5: 记录并提交**

```bash
git add README.md docs/evaluation/m2-acceptance.md
git commit -m "test: verify patched goose UTF-8, diff and provider presets"
```

---

## Phase B

### Task 5: 工具参数修复补丁

**Files:**
- Create: `patches/goose/0003-tool-argument-repair.patch`
- Modify: 内置智能体后端的 tool call 解析路径（先定位 `ToolRequest` 构造处）
- Test: 补丁内单元测试

**Interfaces:**
- `repair_tool_arguments(raw: &str) -> Option<String>`：去代码围栏、取首个 `{` 到末个 `}`、去尾随逗号、替换弯引号；返回可被 `serde_json` 解析的字符串。
- 解析失败时先尝试修复，再走现有 `ToolDisposition::ParseError` 重试路径。

- [ ] **Step 1: 定位解析点并写失败测试**
- [ ] **Step 2: 实现修复函数并接入**
- [ ] **Step 3: 跑 `cargo test -p goose` 相关模块**
- [ ] **Step 4: 生成补丁并提交**

### Task 6: 能力画像与失败降级

**Files:**
- Create: `patches/goose/0004-capability-fallback.patch`（或应用侧配置）
- Test: 补丁内单元测试

**Interfaces:**
- 为 provider/model 增加 `capabilities` 元数据（原生工具、并行工具、思考字段、JSON 严格度）。
- 连续 N 次工具参数解析失败后，下一轮在系统提示中加入“改用纯文本工具协议”的降级指令；恢复成功后取消。

### Task 7: 固定任务集与多模型评测

**Files:**
- Create: `docs/evaluation/m2-matrix.md`
- Create: `scripts/run-provider-matrix.ps1`

- 用 M1 的 10 个任务在五家模型上各跑 3 次，记录工具调用合法率、成功率、轮数、首字延迟。
- **阻塞**：Qwen/GLM/Kimi/豆包 Key 未配置；Phase B 验收需先补 Key。

---

## Self-Review

**Spec coverage（M2）：** Windows UTF-8（Task 2）、ACP diff（Task 3）、五家预置（Task 4）、参数修复（Task 5）、能力画像/降级（Task 6）、多模型评测（Task 7）。整合验收（Task 8）。

**类型一致性：** 补丁与 pinned tag 对齐；provider JSON 的 `name` 与 app 默认配置一致；diff structured content 的键与 ACP 转换一致。

**审查重点对应：** 幂等（Task 1）、UTF-8 副作用（Task 2）、diff 正确性（Task 3）、原子替换（Task 1、8）、配置不覆盖（Task 4）。

**未覆盖/阻塞：** Phase B 的多模型评测依赖四家 Key；内置智能体后端的上游构建依赖 git 依赖 `cudaforge`，首次构建需联网抓取。

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- Windows 上读取无 BOM UTF-8 中文文件不再乱码（Task 2）。
- `write` / `edit` 工具完成后客户端能看到结构化 diff（Task 3）。
