# 结构性改造执行规划（2026-12-10）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把审计 §14 暂缓的四项结构性改造拆成可独立交付、可独立回滚的工作流，先做性价比最高的测试补盲与权限收缩，再按证据决定是否推进会话分片。

**Architecture:** 四个工作流彼此不依赖，各自一条分支、一个 PR。D 工作流把 `bootstrap.rs` 的重启循环抽成可注入宿主的纯逻辑并补单测，真 sidecar 契约烟测放 nightly；B 工作流用 Tauri 2 的 `AppManifest::commands` 只门控高风险命令；C 工作流先做 73 个补丁的分类台账，再小批量回推上游；A 工作流不做 big-bang，先收敛会话写入、再以“未激活会话快照缓存”做分片试点。

**Tech Stack:** Rust（Tauri 2、std 进程/线程）、TypeScript（React 19、Zustand、Vitest）、Node 24（契约脚本，复用 `ui/node_modules/ws`）、GitHub Actions（windows-latest）、PowerShell（presubmit 脚本）。

**Spec:** `docs/audit/full-repo-audit-2026-12-09.md` §9–§14（架构判断、性能、持续建议、修订落实状态）。本规划不新增用户可见行为，因此不新增 `docs/specs/`；若 B 工作流门控导致某个界面流程变化，必须先补对应 `TECH.md` 的复杂度跟踪。

---

## Global Constraints

- 平台仅 Windows x64；所有命令在仓库根目录执行。
- 每个任务遵守 TDD：先写失败测试，确认失败原因，再写最小实现。
- 完成标准是 `scripts/presubmit.ps1` 全绿；不得跳过 hook、不得注释失败测试换取通过。
- 不新增依赖。契约脚本复用 `ui` 已有的 `ws`；若确需新增，先在本规划的对应任务里补“复杂度跟踪”并获批。
- 不在本规划范围内改用户可见文案；如新增文案，必须走 `t()` 并补 `ui/src/i18n.test.ts` 覆盖。
- 不在日志、测试快照、契约产物中写入真实密钥；契约脚本只用随机 token 和临时目录。
- 每个工作流单独分支、单独 PR，不混提；提交信息遵循仓库既有英文 conventional commits。
- 外部动作（向上游提 PR、推送、发布）需要用户单独点名授权，规划只准备本地证据。

**总排序（来自审计 §14 与已确认的收益/成本判断）：**

```text
D1 bootstrap 状态机单测（低成本，进 PR 门禁）
  → B 高风险命令 capability 分组
  → C 补丁分类，小批量回推
  → D2 nightly sidecar 契约烟测
  → A1 会话写入收敛 → A2 快照缓存试点（A3/大重构需再过决策门）
```

---

## Track D1：bootstrap 重启循环可测化

**目标：** `restart_backend` 的重试、退避、退出中止、并发互斥可在无真实进程的情况下单测。

**Files:**
- Modify: `apps/desktop/src-tauri/src/bootstrap.rs:38-159`
- Test: 同文件 `#[cfg(test)] mod tests`（新增）

**现状锚点：**
- 并发闸门：`RESTART_IN_PROGRESS` 静态 `AtomicBool`，`bootstrap.rs:38-47`。
- 重试循环：`for attempt in 0..3`，退避 `300 * attempt` 毫秒，`bootstrap.rs:95-158`。
- 就绪等待与 abort 检查：`bootstrap.rs:125-138`。

### Task 1 (D1.1)：抽出重启宿主接口并补四条单测

**Files:**
- Modify: `apps/desktop/src-tauri/src/bootstrap.rs`
- Test: `apps/desktop/src-tauri/src/bootstrap.rs`（`mod tests`）

**Interfaces:**
- Produces:

```rust
pub(crate) trait RestartHost {
    fn exiting(&self) -> bool;
    fn stop_previous(&mut self);
    fn kill_stale(&mut self) -> Result<(), String>;
    fn spawn(&mut self) -> Result<(), String>;
    fn record_pid(&mut self) -> Result<(), String>;
    fn wait_ready(&mut self) -> Option<u16>;
    fn commit(&mut self, port: u16) -> Result<(), String>;
    fn cleanup_child(&mut self);
    fn sleep(&mut self, delay: std::time::Duration);
}

pub(crate) fn run_restart(host: &mut impl RestartHost) -> Result<(), String>;
```

- Consumes: 现有 `spawn_goose`、`wait_for_discovered_sidecar`、`platform::{record_sidecar_pid, clear_sidecar_pid, kill_stale_sidecar, keep_sidecar_alive_with_app, close_sidecar_job}`。

- [ ] **Step 1: 写失败测试**

在 `bootstrap.rs` 末尾新增测试模块，先放一个记录调用的 `FakeHost` 和一个成功用例：

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[derive(Default)]
    struct FakeHost {
        spawn_results: Vec<Result<(), String>>,
        ready_results: Vec<Option<u16>>,
        exiting: bool,
        commits: Vec<u16>,
        sleeps: Vec<Duration>,
        cleaned: usize,
    }

    impl RestartHost for FakeHost {
        fn exiting(&self) -> bool { self.exiting }
        fn stop_previous(&mut self) {}
        fn kill_stale(&mut self) -> Result<(), String> { Ok(()) }
        fn spawn(&mut self) -> Result<(), String> {
            self.spawn_results.remove(0)
        }
        fn record_pid(&mut self) -> Result<(), String> { Ok(()) }
        fn wait_ready(&mut self) -> Option<u16> {
            self.ready_results.remove(0)
        }
        fn commit(&mut self, port: u16) -> Result<(), String> {
            self.commits.push(port);
            Ok(())
        }
        fn cleanup_child(&mut self) { self.cleaned += 1; }
        fn sleep(&mut self, delay: Duration) { self.sleeps.push(delay); }
    }

    #[test]
    fn restart_succeeds_on_first_ready() {
        let mut host = FakeHost {
            spawn_results: vec![Ok(())],
            ready_results: vec![Some(5199)],
            ..Default::default()
        };
        assert!(run_restart(&mut host).is_ok());
        assert_eq!(host.commits, vec![5199]);
        assert!(host.sleeps.is_empty());
        assert_eq!(host.cleaned, 0);
    }
}
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml bootstrap::tests::restart_succeeds_on_first_ready -- --nocapture
```

Expected: 编译失败，`RestartHost`/`run_restart` 未定义。

- [ ] **Step 3: 写最小实现**

在 `bootstrap.rs` 中新增 trait 与循环，并把 `restart_backend` 改为构造生产宿主后调用 `run_restart`。循环语义必须与现行一致：

```rust
pub(crate) fn run_restart(host: &mut impl RestartHost) -> Result<(), String> {
    let mut last_error = String::from("Zoder 后端未能重新启动");
    for attempt in 0..3 {
        if host.exiting() {
            return Err("应用正在退出".to_string());
        }
        if attempt > 0 {
            host.sleep(std::time::Duration::from_millis(300 * attempt));
        }
        if let Err(error) = host.spawn() {
            last_error = format!("无法启动 Zoder 后端：{error}");
            continue;
        }
        if let Err(error) = host.record_pid() {
            host.cleanup_child();
            last_error = format!("无法记录 Zoder 后端进程：{error}");
            continue;
        }
        let Some(port) = host.wait_ready() else {
            host.cleanup_child();
            last_error = "Zoder 后端未在启动超时内就绪".to_string();
            continue;
        };
        if host.exiting() {
            host.cleanup_child();
            return Err("应用正在退出".to_string());
        }
        host.commit(port)?;
        return Ok(());
    }
    Err(last_error)
}
```

生产宿主 `RealRestartHost<'a>` 持有 `&'a GooseState` 与本轮 `Option<Child>`，实现与现有 `spawn_goose` 等调用一一对应；`restart_backend` 保留现有原子闸门与 `RestartGuard`。

- [ ] **Step 4: 补三条失败路径测试**

```rust
#[test]
fn restart_retries_spawn_failures_with_backoff() {
    let mut host = FakeHost {
        spawn_results: vec![Err("boom".into()), Err("boom".into()), Ok(())],
        ready_results: vec![Some(5199)],
        ..Default::default()
    };
    assert!(run_restart(&mut host).is_ok());
    assert_eq!(
        host.sleeps,
        vec![Duration::from_millis(300), Duration::from_millis(600)]
    );
}

#[test]
fn restart_retries_ready_timeouts() {
    let mut host = FakeHost {
        spawn_results: vec![Ok(()), Ok(())],
        ready_results: vec![None, Some(5200)],
        ..Default::default()
    };
    assert!(run_restart(&mut host).is_ok());
    assert_eq!(host.commits, vec![5200]);
    assert_eq!(host.cleaned, 1);
}

#[test]
fn restart_aborts_when_exiting() {
    let mut host = FakeHost {
        exiting: true,
        spawn_results: vec![Ok(())],
        ready_results: vec![Some(5199)],
        ..Default::default()
    };
    assert_eq!(run_restart(&mut host).unwrap_err(), "应用正在退出");
}
```

- [ ] **Step 5: 跑测试确认通过**

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml bootstrap::tests -- --nocapture
```

Expected: 4 passed。

- [ ] **Step 6: 提交**

```bash
git add apps/desktop/src-tauri/src/bootstrap.rs
git commit -m "test(bootstrap): cover restart retries and aborts"
```

### Task 2 (D1.2)：并发闸门单测

**Files:**
- Modify: `apps/desktop/src-tauri/src/bootstrap.rs:38-47`
- Test: 同文件 `mod tests`

**Interfaces:**
- Produces:

```rust
struct RestartGate(std::sync::atomic::AtomicBool);

impl RestartGate {
    const fn new() -> Self;
    fn enter(&self) -> Option<RestartGuard>;
}
```

- [ ] **Step 1: 写失败测试**

```rust
#[test]
fn restart_gate_rejects_overlapping_restart() {
    let gate = RestartGate::new();
    let first = gate.enter().expect("first enter");
    assert!(gate.enter().is_none());
    drop(first);
    assert!(gate.enter().is_some());
}
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml bootstrap::tests::restart_gate_rejects_overlapping_restart -- --nocapture
```

- [ ] **Step 3: 实现并把 `RESTART_IN_PROGRESS` 换成 `static RESTART_GATE: RestartGate`**

保持错误文案 `"后端正在重启，请稍候"` 不变。

- [ ] **Step 4: 跑测试与 clippy**

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml bootstrap::tests
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
```

- [ ] **Step 5: 提交**

```bash
git add apps/desktop/src-tauri/src/bootstrap.rs
git commit -m "refactor(bootstrap): make the restart gate testable"
```

### Task 3 (D1.3)：bootstrap 载荷格式单测

**Files:**
- Modify: `apps/desktop/src-tauri/src/bootstrap.rs:14-21`

- [ ] **Step 1: 写失败测试**

```rust
#[test]
fn bootstrap_payload_uses_ticket_fragment() {
    let payload = bootstrap_payload(5199, "ticket-1", r"C:\work");
    assert_eq!(payload.acp_url, "ws://127.0.0.1:5199/acp#ticket-auth");
    assert_eq!(payload.token, "ticket-1");
    assert_eq!(payload.cwd, r"C:\work");
}
```

- [ ] **Step 2: 确认失败后抽出 `fn bootstrap_payload(port: u16, ticket: &str, cwd: &str) -> Bootstrap`，命令改为调用它**

- [ ] **Step 3: 跑测试并提交**

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml bootstrap::tests
git add apps/desktop/src-tauri/src/bootstrap.rs
git commit -m "test(bootstrap): pin the acp url fragment shape"
```

---

## Track B：高风险命令 capability 分组

**目标：** 让约 22 个高风险命令必须由 capability 显式授权，其余命令保持现状。不追求门控 124 个命令。

**依据（Tauri v2）：** 已注册命令默认对所有窗口放行；需要在 `build.rs` 用 `tauri_build::AppManifest::new().commands(&[...])` 声明后，才会生成 `allow-*` 权限并在 `capabilities` 中引用生效。`gen/schemas/desktop-schema.json` 由构建生成，可作为权限标识符的事实来源。

**Files:**
- Modify: `apps/desktop/src-tauri/build.rs`（当前为 `tauri_build::build()`）
- Modify: `apps/desktop/src-tauri/capabilities/default.json`
- Create: `scripts/check-capabilities.mjs`
- Create: `scripts/check-capabilities.test.mjs`
- Modify: `scripts/presubmit.ps1`（新增门禁）
- Create: `docs/security/command-capabilities.md`（门控清单与理由）

### Task 4 (B1)：确定门控清单

**Files:**
- Create: `docs/security/command-capabilities.md`

清单（来自 `main.rs:245` 注册与各模块 `#[tauri::command]`，按“写盘 / 起进程 / 暴露网络 / 改仓库状态”归类）：

```text
write_workspace_file
create_workspace_entry
delete_workspace_entry
rename_workspace_entry
open_path
reveal_path
terminal_start
terminal_input
terminal_resize
terminal_restart
terminal_stop
terminal_stop_all
save_engine_setting
save_prompt
reset_prompt
set_typesafe_key
has_typesafe_key
set_provider_key
clear_provider_key
start_local_control
stop_local_control
start_pairing
stop_pairing
revoke_pairing_client
preview_open
snapshot_undo
snapshot_restore_overwritten
workspace_git_checkout
```

- [ ] **Step 1: 写文档，逐条给出“为什么危险”和“谁需要它”**

格式固定：命令名 | 风险类别 | 调用方（文件） | 是否门控。只列上述命令，不展开其余 90 余个。

- [ ] **Step 2: 提交**

```bash
git add docs/security/command-capabilities.md
git commit -m "docs: list the commands that need explicit capabilities"
```

### Task 5 (B2)：在 build.rs 声明并接 capability

**Files:**
- Modify: `apps/desktop/src-tauri/build.rs`
- Modify: `apps/desktop/src-tauri/capabilities/default.json`

- [ ] **Step 1: 先门控一个最小子集，确认构建产物**

```rust
const GATED_COMMANDS: &[&str] = &["open_path"];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(GATED_COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
```

- [ ] **Step 2: 构建并从生成的 schema 读取真实权限标识符**

```powershell
cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml
```

```powershell
Select-String -Path apps/desktop/src-tauri/gen/schemas/desktop-schema.json -Pattern 'allow-open-path|open_path'
```

Expected: 找到生成的 allow 权限名。文档未固定 app 命令的 kebab 转换规则，因此以 schema 输出为准，不猜名字。

- [ ] **Step 3: 在 `capabilities/default.json` 引用生成的权限，验证命令仍可用**

```json
"permissions": [
  "core:default",
  "window-state:default",
  "notification:default",
  "updater:default",
  "<generated-allow-identifier>"
]
```

跑 `npm --prefix ui run test:e2e`，确认文件“打开/定位”流程不受影响。

- [ ] **Step 4: 把 `GATED_COMMANDS` 扩到 B1 清单，逐个从 schema 核对标识符并加入 capability**

每扩一批（建议 5 个）跑一次：

```powershell
cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
npm --prefix ui run test:e2e
```

- [ ] **Step 5: 提交**

```bash
git add apps/desktop/src-tauri/build.rs apps/desktop/src-tauri/capabilities/default.json apps/desktop/src-tauri/gen/schemas
git commit -m "build: gate high-risk commands behind capabilities"
```

### Task 6 (B3)：加静态门禁，防止清单与 capability 漂移

**Files:**
- Create: `scripts/check-capabilities.mjs`
- Create: `scripts/check-capabilities.test.mjs`
- Modify: `scripts/presubmit.ps1`

**Interfaces:**
- Produces:

```js
// 返回 { ok: boolean, missing: string[], extra: string[] }
export function checkCapabilities({ buildRs, capabilityJson });
```

- [ ] **Step 1: 写失败测试**

```js
import { describe, expect, it } from "vitest";
import { checkCapabilities } from "./check-capabilities.mjs";

describe("capabilities", () => {
  it("flags a gated command without an allow permission", () => {
    const result = checkCapabilities({
      buildRs: 'const GATED_COMMANDS: &[&str] = &["open_path"];',
      capabilityJson: JSON.stringify({ permissions: ["core:default"] }),
    });
    expect(result.missing).toEqual(["open_path"]);
  });

  it("passes when every gated command has an allow permission", () => {
    const result = checkCapabilities({
      buildRs: 'const GATED_COMMANDS: &[&str] = &["open_path"];',
      capabilityJson: JSON.stringify({ permissions: ["allow-open-path"] }),
    });
    expect(result.ok).toBe(true);
  });
});
```

测试用 `ui` 的 Vitest 运行（与 `scripts/check-model-surface.test.mjs` 的既有做法一致）。

- [ ] **Step 2: 跑测试确认失败**

```powershell
npm --prefix ui test -- --run check-capabilities.test.mjs
```

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现解析与比较；名称匹配同时接受 `allow-<command>` 与 `allow-<kebab>`**

- [ ] **Step 4: 确认通过并接入 presubmit**

在 `scripts/presubmit.ps1` 的脚本自检段追加：

```powershell
Step "capabilities" { npm --prefix ui test -- --run check-capabilities.test.mjs }
```

（使用该文件现有的 `Step` 包装名与写法，不另起一套。）

- [ ] **Step 5: 全量验证并提交**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1
git add scripts/check-capabilities.mjs scripts/check-capabilities.test.mjs scripts/presubmit.ps1
git commit -m "test: keep gated commands and capabilities in sync"
```

### Task 7 (B4)：手工负向验证

无 tauri-driver 时不做自动化拒绝测试，改为一次可复现的手工验证并记录在 `docs/security/command-capabilities.md`：

- [ ] **Step 1: 临时从 capability 移除一个低影响权限（如 `open_path`），构建运行**

Expected: 调用被拒绝，前端出现错误提示。

- [ ] **Step 2: 恢复权限，确认功能正常，记录验证日期与构建号**

---

## Track C：补丁分类与小批量回推上游

**目标：** 把 73 个补丁分为“通用 / 灰色 / 私有”，只回推通用候选；不追求减少全部补丁。

**Files:**
- Create: `docs/goose/upstream-triage.md`
- Create: `docs/goose/backport-candidates/`（每个候选一份说明，含 diff 摘要与测试记录）

### Task 8 (C1)：生成分类台账

- [ ] **Step 1: 收集每个补丁的元数据**

```bash
for f in patches/goose/*.patch; do
  echo "== $f";
  grep -m1 '^Subject:' "$f" || true;
  grep '^+++ b/' "$f" | sed 's|^+++ b/||' | sort -u | head -5;
done
```

- [ ] **Step 2: 按规则分类并写入 `docs/goose/upstream-triage.md`**

规则：

- **通用**：只改上游既有文件、修复跨平台/协议/工具调用的普适缺陷、可写上游测试、不含 Zoder 专属 env/端口/技能包/协议扩展。
- **灰色**：上游未必接受，但依赖面小（例如对 goose server 的启动参数或健康检查的通用改进）。
- **私有**：含 `ZODER_` 前缀、secret broker、技能包、worktree 隔离、信任文件、UI 协议扩展。

表格列：补丁 | 触及文件 | 分类 | 上游是否已有相关 issue/PR | 回推价值（高/中/低） | 决策。

- [ ] **Step 3: 提交**

```bash
git add docs/goose/upstream-triage.md
git commit -m "docs: triage goose patches for upstream backports"
```

### Task 9 (C2)：3 个试点候选（先验证再外发）

候选先按名称标记为“待验证”，分类时以实际 diff 为准：

1. `0001-windows-utf8-shell.patch`
2. `0002-acp-diff-output.patch`
3. `0003-tool-argument-repair.patch`

- [ ] **Step 1: 在干净的 goose 检出（固定提交 `12226d47d49606fae384e3e212c68f08ef862454`）上逐个应用**

```powershell
git clone https://github.com/block/goose.git .build/upstream-goose
git -C .build/upstream-goose checkout 12226d47d49606fae384e3e212c68f08ef862454
git -C .build/upstream-goose apply --check ../../../patches/goose/0001-windows-utf8-shell.patch
```

- [ ] **Step 2: 在 goose 仓库内跑受影响 crate 的测试，记录命令与输出到候选说明**

- [ ] **Step 3: 写候选说明：动机、行为变化、测试证据、与 Zoder 私有逻辑的边界**

- [ ] **Step 4: 仅在用户点名授权后，才向上游建 issue/PR；本规划只准备材料**

### Task 10 (C3)：维护节奏

- [ ] **Step 1: 每次升级 goose 后，用 `scripts/check-patch-compat.ps1` 的结果更新台账的“上游已合并”列**

- [ ] **Step 2: 每季度复核一次，目标是把“私有”集合压到最小可维护集，不做一次性大清理**

---

## Track D2：nightly sidecar 契约烟测

**目标：** 用真实内置引擎验证 ACP 握手与会话创建，不进入 PR 门禁，避免拖慢 CI。

**Files:**
- Create: `ui/scripts/sidecar-contract.mjs`
- Modify: `ui/package.json`（新增 `"test:sidecar-contract": "node scripts/sidecar-contract.mjs"`）
- Create: `.github/workflows/sidecar-contract.yml`

**接口事实（来自现有代码）：**
- 引擎启动参数：`serve --host 127.0.0.1 --port 0 --enable-scheduler`，cwd 为 home（`goose.rs:390-440`）。
- 健康检查：`GET /ready` + `X-Secret-Key: <token>`，响应体含 `ok`（`goose.rs:231-249`）。
- ACP 端点：`/acp?token=<secret>`（`acp_proxy.rs:151`、`:463`）。
- 端口发现：按子进程 PID 查监听端口，逐个 `/ready` 探测（`goose.rs:290-318`）。

### Task 11 (D2.1)：契约脚本

- [ ] **Step 1: 写脚本，断言三件事**

`ui/scripts/sidecar-contract.mjs` 的结构：

```js
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const bin = process.env.ZODER_ENGINE_BIN;
if (!bin) {
  console.error("ZODER_ENGINE_BIN is required");
  process.exit(2);
}

const home = mkdtempSync(join(tmpdir(), "zoder-sidecar-contract-"));
const token = crypto.randomBytes(16).toString("hex");
const child = spawn(bin, ["serve", "--host", "127.0.0.1", "--port", "0", "--enable-scheduler"], {
  cwd: home,
  env: {
    ...process.env,
    GOOSE_DISABLE_TELEMETRY: "1",
    GOOSE_SERVER__SECRET_KEY: token,
  },
  stdio: ["ignore", "ignore", "pipe"],
});

// 1) 由 PID 找到监听端口，2) GET /ready 必须返回 ok，
// 3) 打开 /acp?token=，发送 initialize，断言 result 含 agentCapabilities，
//    再发送 session/new，断言返回 sessionId。
```

脚本要求：

- 所有等待有截止时间（建议 30 秒），超时输出已收集的 stdout/stderr 并以非零码退出。
- `finally` 中 `child.kill()`、关闭 WebSocket、删除临时目录。
- 不对模型发 prompt，避免网络与凭据依赖。

- [ ] **Step 2: 本地用已构建的二进制跑一次**

```powershell
$env:ZODER_ENGINE_BIN = "apps/desktop/src-tauri/binaries/zoder-engine-x86_64-pc-windows-msvc.exe"
npm --prefix ui run test:sidecar-contract
```

Expected: 退出码 0，输出 `initialize ok`、`session/new ok`。

- [ ] **Step 3: 提交**

```bash
git add ui/scripts/sidecar-contract.mjs ui/package.json
git commit -m "test: add a sidecar acp contract smoke"
```

### Task 12 (D2.2)：nightly 工作流

- [ ] **Step 1: 新建 `.github/workflows/sidecar-contract.yml`**

```yaml
name: sidecar contract

on:
  schedule:
    - cron: '11 5 * * *'
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: sidecar-contract
  cancel-in-progress: true

jobs:
  contract:
    runs-on: windows-latest
    timeout-minutes: 90
    env:
      AWS_LC_SYS_PREBUILT_NASM: '1'
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4
        with:
          node-version: '22'
          cache: npm
          cache-dependency-path: ui/package-lock.json
      - name: Install UI dependencies
        shell: pwsh
        working-directory: ui
        run: npm ci
      - name: Build sidecar
        shell: pwsh
        run: ./scripts/build-goose.ps1
      - name: Contract smoke
        shell: pwsh
        env:
          ZODER_ENGINE_BIN: apps/desktop/src-tauri/binaries/zoder-engine-x86_64-pc-windows-msvc.exe
        run: npm --prefix ui run test:sidecar-contract
      - name: Upload sidecar log
        if: always()
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
        with:
          name: sidecar-contract-log
          path: |
            ${{ runner.temp }}/zoder-sidecar-contract-*/goose-sidecar.log
          if-no-files-found: warn
```

- [ ] **Step 2: 用 `workflow_dispatch` 手动跑一次，确认不进入 PR 门禁**

- [ ] **Step 3: 提交**

```bash
git add .github/workflows/sidecar-contract.yml
git commit -m "ci: run the sidecar contract smoke nightly"
```

---

## Track A：会话写入收敛与分片试点（不做 big-bang）

**目标：** 先把“活跃会话写入”收敛到一个入口，再以“未激活会话快照缓存”验证分片收益；A2 之后设决策门，不达阈值就停。

**现状锚点：**
- `items` 初始化：`ui/src/state/store.ts:1693`。
- 通知写入：`ui/src/state/store.ts:1206`。
- 零散 `currentId` 守卫：`store.ts:569`、`578`、`1619`、`1634`、`2903`、`2917`、`2929`。
- 纯转录更新函数：`ui/src/acp/transcript.ts:667`（`applyUpdate`）。

### Task 13 (A0)：记录基线（半天）

- [ ] **Step 1: 记录指标并写入本规划附录**

```powershell
(Get-Content ui/src/state/store.ts).Count
(Get-Content ui/src/App.tsx).Count
(Select-String -Path ui/src/App.tsx -Pattern 'useEffect\(').Count
npm --prefix ui test -- --run
```

记录：行数（当前 store 3304 / App 2589）、`useEffect` 数（当前 28）、UI 单测总耗时、E2E 29 例耗时。

### Task 14 (A1)：收敛活跃会话写入

**Files:**
- Modify: `ui/src/state/store.ts`
- Test: `ui/src/state/store.test.ts`

**Interfaces:**
- Produces:

```ts
function patchActiveSession(
  sessionId: string,
  patch: Pick<AppState, "items" | "status" | "notice" | "suggestion" | "permission">,
): void;
```

- [ ] **Step 1: 写失败测试**

新增用例：当前会话为 `s2` 时，对 `s1` 调用内部写入入口不得改变 `items/status`；对 `s2` 必须生效。测试通过导出一个测试用包装（`__test_patchActiveSession`）或在 `createState` 返回值上暴露同名方法，二者择一，优先不改公开 API：把 helper 放在模块级并导出供测试。

```ts
it("ignores view patches for inactive sessions", () => {
  const store = makeStore(new FakeConnection());
  const state = store.getState();
  state.patchActiveSession?.("other", { status: "streaming" });
  expect(store.getState().status).toBe("idle");
});
```

- [ ] **Step 2: 确认失败后实现 helper，替换 7 处纯守卫写入**

只替换“仅在当前会话为真时写视图”的守卫（`569/578/1619/1634/2903/2917/2929`）；保留需要同时更新后台状态的逻辑（如 `runningSessions`）。

- [ ] **Step 3: 跑单测与构建**

```powershell
npm --prefix ui test -- --run
npm --prefix ui run build
```

- [ ] **Step 4: 提交**

```bash
git add ui/src/state/store.ts ui/src/state/store.test.ts
git commit -m "refactor(store): funnel active-session view writes"
```

### Task 15 (A2)：未激活会话快照缓存（试点）

**Files:**
- Create: `ui/src/state/sessionSnapshots.ts`
- Modify: `ui/src/state/store.ts`（仅 `openSession`/切换与通知写入两处）
- Test: `ui/src/state/sessionSnapshots.test.ts`

**Interfaces:**
- Produces:

```ts
export interface SessionSnapshot {
  items: TranscriptItem[];
  status: "idle" | "streaming" | "connecting";
  usage: Usage | null;
  notice: string | null;
  suggestion: string | null;
  permission: Permission | null;
}

export function saveSnapshot(map: Map<string, SessionSnapshot>, id: string, snapshot: SessionSnapshot): void;
export function takeSnapshot(map: Map<string, SessionSnapshot>, id: string): SessionSnapshot | undefined;
export const MAX_SNAPSHOTS = 8;
```

- [ ] **Step 1: 写失败测试**

```ts
it("keeps the newest eight snapshots", () => {
  const map = new Map<string, SessionSnapshot>();
  for (let i = 0; i < 10; i += 1) saveSnapshot(map, `s${i}`, snapshot(i));
  expect(map.size).toBe(8);
  expect(map.has("s0")).toBe(false);
});
```

再加三条 store 级测试：A→B→A 恢复视图；后台 turn 完成不覆盖当前会话；缓存超过上限时最旧被淘汰。

- [ ] **Step 2: 确认失败后实现纯缓存函数，再接入 store 的切换与通知路径**

接入范围严格限定：`openSession` 离开前保存、进入时优先恢复；`1206` 的通知写入在会话非激活时只写快照，不 `set` 视图。不改其余状态字段。

- [ ] **Step 3: 全量验证**

```powershell
npm --prefix ui test -- --run
npm --prefix ui run test:e2e
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1
```

- [ ] **Step 4: 提交**

```bash
git add ui/src/state/sessionSnapshots.ts ui/src/state/sessionSnapshots.test.ts ui/src/state/store.ts ui/src/state/store.test.ts
git commit -m "feat(store): keep snapshots for background sessions"
```

- [ ] **Step 5: 决策门（A2 之后）**

只有同时满足以下条件才继续做“全量按会话分片”：

1. 缓存试点连续两周无 E2E/单测回退；
2. 切会话平均耗时增幅不超过 10%（用 A0 基线对比手动计时）；
3. 内存增量可接受（同时缓存 ≤ 8 个会话，单会话上限沿用现有 16 000 字符截断）。

不满足则停在 A1/A2，不再扩大。

### Task 16 (A3)：App 副作用分组（可选，A1/A2 稳定后）

**Files:**
- Create: `ui/src/app/useBackendBootstrap.ts`
- Create: `ui/src/app/useWorkspaceWatcher.ts`
- Create: `ui/src/app/useUpdateChecker.ts`
- Modify: `ui/src/App.tsx`

- [ ] **Step 1: 逐组把 `useEffect` 原样搬进 hook，不改逻辑**

- [ ] **Step 2: 每搬一组跑一次**

```powershell
npm --prefix ui test -- --run
npm --prefix ui run test:e2e
```

- [ ] **Step 3: 全部搬完再提交**

```bash
git add ui/src/App.tsx ui/src/app
git commit -m "refactor(app): group startup effects into hooks"
```

---

## 验证矩阵

| 工作流 | 必跑 |
|---|---|
| D1 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml bootstrap::tests`；`cargo clippy ... -D warnings` |
| B | `cargo build`；`npm --prefix ui test -- --run`；`npm --prefix ui run test:e2e`；`scripts/presubmit.ps1` |
| C | `scripts/check-patch-compat.ps1 -Pinned`；候选补丁在 goose 仓库的受影响 crate 测试 |
| D2 | `npm --prefix ui run test:sidecar-contract`；nightly 工作流手动触发一次 |
| A | `npm --prefix ui test -- --run`；`npm --prefix ui run build`；`npm --prefix ui run test:e2e`；`scripts/presubmit.ps1` |

## 风险与回滚

| 工作流 | 主要风险 | 回滚方式 |
|---|---|---|
| D1 | 抽接口改变重试语义 | 单 PR；回滚提交即恢复原循环 |
| B | capability 配错导致功能或安全边界异常 | 按 5 个命令一批提交；出问题回滚该批 capability 条目 |
| C | 上游拒绝或反复改稿 | 不影响本仓；候选说明与 diff 保留在 docs，随时停止 |
| D2 | nightly 抖动、构建超时 | 工作流独立；不满足则只保留手动触发 |
| A2 | 缓存与 session/load 回放叠加导致视图错乱 | 功能提交独立；回滚 A2 提交即回到 A1 |
| A3 | 纯搬移引入时序变化 | E2E 覆盖；逐组提交，可单独回滚 |

## 工作量估算（单人，含测试与验证）

| 工作流 | 估算 | 备注 |
|---|---|---|
| D1 | 1.5–2 人日 | 不改协议，测试为主 |
| B | 2–3 人日 | 主要是逐批核对 schema 与回归 |
| C1/C2 | 2–4 人日 | 回推本身另计，且需外部授权 |
| D2 | 2–3 人日 | 脚本与工作流各半天，调试端口发现占大头 |
| A0/A1 | 1–2 人日 | 小步、可回滚 |
| A2 | 3–5 人日 | 试点范围严格限定 |
| A3 | 2–3 人日 | 机械搬移 |

## 附录：基线（2026-12-10，commit 5866791 上的实测值）

- `ui/src/state/store.ts` 行数：3304
- `ui/src/App.tsx` 行数：2589
- `App.tsx` 中 `useEffect` 数量：28（`store.ts` 中另有 0 个）
- UI 单测：174 个文件 / 1259 个用例 / Vitest 总耗时 28.19s
- E2E：29 个用例 / 23.9s（`npm --prefix ui run test:e2e`）
- `scripts/presubmit.ps1` 总耗时：Task 14 起跑 presubmit 时补记（本轮未单独计时）
