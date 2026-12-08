# RustCode 命令级审批策略 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在打过补丁的内置智能体后端中实现按命令前缀的 allow / prompt / forbidden 策略，让 RustCode 的审批从“整工具开关”升级为“命令级规则”，并在审批界面显示命中的规则与原因。

**Architecture:** 在内置智能体后端的 `permission` 模块新增纯函数式的命令解析与规则匹配层（`command_policy`），以及一个每次求值都读取用户级与项目级 YAML 的管理器（`command_policy_manager`）。`PermissionInspector` 在现有工具级权限之前求值命令策略，把结果映射到 `Allow` / `RequireApproval` / `Deny`；`on_confirmation` 在用户选择“始终允许/拒绝”时只学习安全前缀，避免把整个 shell 工具设为永久放行。

**Tech Stack:** Rust（内置智能体后端 v1.61.1）、`serde_yaml`、`shell-words`、`fs2`、`tempfile`（均已在依赖树中）、ACP、React/TypeScript（RustCode UI）。

**Spec:** `docs/superpowers/specs/2026-12-03-rust-claude-desktop-design.md`（§7.3 工具与权限）；参考实现：`参考/codex/codex-rs/core/src/exec_policy.rs`、`参考/codex/codex-rs/execpolicy/README.md`、`参考/codex/codex-rs/shell-command/src/command_safety/windows_dangerous_commands.rs`。

## Global Constraints

- 补丁基准：内置智能体后端 tag `v1.61.1`（commit `66a0e6c`）；所有内置智能体后端改动最终导出为 `patches/goose/0006-command-policy.patch`，按文件名顺序在 `0001..0005` 之后应用。
- 工作目录：内置智能体后端改动在 `.build/goose` 内完成；该目录是 gitignored 的构建副本。**在导出补丁之前不要运行 `scripts/build-goose.ps1`**，它会 `reset --hard v1.61.1` 并丢弃未导出提交。
- 决策强度：`Forbidden > Prompt > Allow`。多条规则命中时取最严格；同强度取最长 `pattern` 的 `justification`。
- 显式工具级 `NeverAllow` 不可被命令级 `Allow` 覆盖；`Forbidden` / `Prompt` 始终可以收紧。
- `Auto` 模式不弹审批：`Prompt` 规则在该模式下转为 `Deny`，原因写明“auto 模式无法审批，请切换到 approve 或添加 allow 规则”。
- 只对 developer 的 shell 工具生效：工具名精确为 `shell` 或 `developer__shell`；其他工具、MCP 工具、`code_execution` 不在本计划范围。
- 规则文件：
  - 用户级：`<goose config dir>/command_rules.yaml`（与 `permission.yaml` 同目录）。
  - 项目级：`<workspace>/.rustcode/command_rules.yaml`。
  - 单文件上限 64 KiB；无效规则逐条跳过并 `tracing::warn!`，不得让整个文件失效或让进程崩溃。
- 不新增第三方依赖；使用已有的 `shell-words`、`serde_yaml`、`fs2`、`tempfile`。
- Windows 下首 token 的命令名与规则匹配不区分大小写；匹配时允许用路径的 basename（`C:\Windows\System32\CMD.EXE` 匹配 `cmd.exe`）。
- 内置 reason 用英文（与内置智能体后端现有字符串一致）；用户规则里的 `justification` 原样透传。RustCode UI 用中文标签包裹显示。
- “始终允许/拒绝”只学习前缀规则，不把整个 shell 工具写入 `permission.yaml`；学习失败时宁可不持久化，也不放宽到整工具。
- 用户可见的规则格式：

```yaml
version: 1
rules:
  - pattern: ["git", "status"]
    decision: allow
    justification: "只读命令"
  - pattern: ["git", "push"]
    decision: prompt
  - pattern: ["rm"]
    decision: forbidden
    justification: "使用文件工具或 git 回滚替代"
learned:
  - pattern: ["cargo", "test"]
    decision: allow
```

## Review Focus

1. **复合命令绕过**：`echo hi && rm -rf /`、`Get-ChildItem | Remove-Item -Recurse`、`cmd1; cmd2` 中的危险段仍应命中 `rm` / `remove-item` 规则并触发审批或拒绝；不能因为命令不是“干净前缀”就整体跳过。测试在 Task 1。
2. **显式拒绝不被放宽**：用户已把 shell 工具设为 `NeverAllow` 时，`allow` 规则不得放行。测试在 Task 3。
3. **“始终允许”不能扩权**：对 `powershell -Command ...`、`bash -c ...`、`node -e ...` 选择“始终允许”时不得持久化任何规则，也不得退化成整工具 AlwaysAllow。测试在 Task 4。
4. **坏规则文件不失效**：一条 `decision: bogus`、空 `pattern` 或超过 64 KiB 的文件不能让其余规则失效，也不能导致启动失败。测试在 Task 2。
5. **Windows 路径与大小写**：`C:\Windows\System32\CMD.EXE /c dir` 应命中 `["cmd.exe"]` 的 prompt 规则。测试在 Task 1 与 Task 4。

---

## File Structure

```
.build/goose/crates/goose/src/permission/
├── command_policy.rs              # 新：决策类型、命令解析、规则匹配、内置规则
├── command_policy_manager.rs      # 新：用户/项目规则文件读取、合并、学习前缀写入
├── mod.rs                         # 改：导出新模块
└── permission_inspector.rs        # 改：在工具级权限前求值命令策略；提供 learn_command_rule

.build/goose/crates/goose/src/
├── agents/services.rs             # 改：构造 CommandPolicyManager 并注入 PermissionInspector
├── tool_inspection.rs             # 改：暴露 learn_command_rule
└── agents/state_machine/tool_approval.rs  # 改：AlwaysAllow/AlwaysDeny 先尝试学习前缀

patches/goose/0006-command-policy.patch   # 最终导出
ui/src/state/store.ts                      # 改：审批状态增加 description
ui/src/components/PermissionDialog.tsx     # 改：显示策略原因
ui/src/components/PermissionDialog.test.tsx
ui/src/state/permission.test.ts
README.md                                  # 改：命令规则文件说明
```

---

### Task 1: 命令解析与规则匹配核心

**Files:**
- Create: `.build/goose/crates/goose/src/permission/command_policy.rs`
- Modify: `.build/goose/crates/goose/src/permission/mod.rs`
- Test: `command_policy.rs` 内联 `#[cfg(test)]`

**Interfaces:**
- Consumes: 无（纯函数层）。
- Produces:
  - `pub enum CommandDecision { Allow, Prompt, Forbidden }`（派生 `Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Deserialize, serde::Serialize`，`#[serde(rename_all = "snake_case")]`，变体顺序即强度）
  - `pub struct CommandRule { pub pattern: Vec<String>, pub decision: CommandDecision, pub justification: Option<String> }`（派生 `Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize`；`justification` 加 `#[serde(default, skip_serializing_if = "Option::is_none")]`）
  - `pub struct PolicyMatch { pub decision: CommandDecision, pub justification: Option<String>, pub matched_pattern: Vec<String> }`
  - `pub struct ParsedCommand { pub tokens: Vec<String>, pub exact: bool }`
  - `pub fn parse_command(command: &str) -> ParsedCommand`
  - `pub fn is_shell_tool(name: &str) -> bool`
  - `pub fn shell_command(arguments: Option<&serde_json::Map<String, serde_json::Value>>) -> Option<String>`
  - `impl CommandRule { pub fn matches(&self, parsed: &ParsedCommand) -> bool }`
  - `impl CommandPolicy { pub fn from_rules(rules: Vec<CommandRule>) -> Self; pub fn evaluate(&self, parsed: &ParsedCommand) -> Option<PolicyMatch>; pub fn with_builtin_rules() -> Self; pub fn extend(&mut self, other: CommandPolicy) }`

- [ ] **Step 1: 写失败测试**

在 `command_policy.rs` 底部加入：

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn rule(pattern: &[&str], decision: CommandDecision, justification: Option<&str>) -> CommandRule {
        CommandRule {
            pattern: pattern.iter().map(|s| s.to_string()).collect(),
            decision,
            justification: justification.map(str::to_string),
        }
    }

    #[test]
    fn allow_rule_matches_prefix() {
        let policy = CommandPolicy::from_rules(vec![rule(&["git", "status"], CommandDecision::Allow, None)]);
        let parsed = parse_command("git status --short");
        assert_eq!(policy.evaluate(&parsed).unwrap().decision, CommandDecision::Allow);
    }

    #[test]
    fn strictest_decision_wins() {
        let policy = CommandPolicy::from_rules(vec![
            rule(&["git"], CommandDecision::Allow, None),
            rule(&["git", "push"], CommandDecision::Forbidden, Some("shared state")),
        ]);
        let parsed = parse_command("git push origin main");
        let matched = policy.evaluate(&parsed).unwrap();
        assert_eq!(matched.decision, CommandDecision::Forbidden);
        assert_eq!(matched.justification.as_deref(), Some("shared state"));
    }

    #[test]
    fn composite_command_matches_embedded_rule() {
        let policy = CommandPolicy::from_rules(vec![rule(&["rm", "-rf"], CommandDecision::Forbidden, None)]);
        let parsed = parse_command("echo hi && rm -rf /");
        assert_eq!(policy.evaluate(&parsed).unwrap().decision, CommandDecision::Forbidden);
    }

    #[test]
    fn quoted_arguments_do_not_split_into_extra_tokens() {
        let parsed = parse_command(r#"git commit -m "fix: a && b""#);
        assert_eq!(parsed.tokens, vec!["git", "commit", "-m", "fix: a && b"]);
    }

    #[test]
    fn non_shell_tool_is_not_affected() {
        assert!(!is_shell_tool("developer__write"));
        assert!(is_shell_tool("developer__shell"));
        assert!(is_shell_tool("shell"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_path_and_case_are_normalized() {
        let policy = CommandPolicy::from_rules(vec![rule(&["cmd.exe"], CommandDecision::Prompt, None)]);
        let parsed = parse_command(r"C:\Windows\System32\CMD.EXE /c dir");
        assert_eq!(policy.evaluate(&parsed).unwrap().decision, CommandDecision::Prompt);
    }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose command_policy`
Expected: FAIL，`command_policy` 模块或类型不存在。

- [ ] **Step 3: 实现解析与匹配**

实现要点：
- `parse_command` 用 `shell_words::split` 得到 `tokens`；`exact` 为 `false` 当命令包含 `|`、`&`、`;`、换行、反引号、`$(`、`>`、`<` 任一字符。
- Windows 下在 tokenize 前把 `\` 规范成 `/`，避免 `shell-words` 把路径反斜杠当转义；token 只用于规则匹配，不用于执行命令。
- `exact == true` 时只从下标 0 做前缀匹配；`exact == false` 时在整个 token 序列上寻找连续子序列匹配，防止 `echo hi && rm -rf /` 绕过。
- `is_shell_tool` 只接受 `"shell"` 与 `"developer__shell"`。
- `shell_command` 读取 arguments 的 `command` 字符串字段。
- 匹配时首 token 比较 basename 且 Windows 下忽略大小写；其余 token 精确比较（Windows 下也忽略大小写）。
- `evaluate` 在所有命中里取 `(decision, pattern.len())` 最大者。
- `with_builtin_rules` 只内置 `Prompt` 规则，不内置自动 `Allow`：
  - `rm`, `del`, `erase`, `rmdir`, `rd`, `remove-item`, `clear-content`, `out-file`, `set-content`
  - `format`, `diskpart`, `shutdown`, `restart-computer`
  - `reg`, `takeown`, `icacls`
  - `git reset --hard`, `git clean -fd`, `git clean -fdx`
  - `npm publish`, `cargo publish`
  - `powershell`, `pwsh`, `cmd`, `cmd.exe`, `sudo`, `runas`, `wsl`
  - 每条内置规则带英文 `justification`，例如 `Some("changes shared state or deletes data")`。内置规则是硬底线，用户 `allow` 不能覆盖同 `pattern` 的内置 `prompt`；因此不把 `git push`、`npm install` 这类常用但可被用户显式允许的命令放进内置列表。

- [ ] **Step 4: 运行确认通过**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose command_policy`
Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git -C .build/goose add crates/goose/src/permission/command_policy.rs crates/goose/src/permission/mod.rs
git -C .build/goose commit -m "feat: add command policy parsing and matching"
```

---

### Task 2: 规则文件管理器与学习规则

**Files:**
- Create: `.build/goose/crates/goose/src/permission/command_policy_manager.rs`
- Modify: `.build/goose/crates/goose/src/permission/mod.rs`
- Test: `command_policy_manager.rs` 内联测试

**Interfaces:**
- Consumes: Task 1 的 `CommandPolicy`, `CommandRule`, `CommandDecision`, `parse_command`, `PolicyMatch`。
- Produces:
  - `pub struct CommandPolicyManager { /* user_rules_path */ }`
  - `pub fn new(config_dir: PathBuf) -> Self`
  - `pub fn evaluate(&self, workspace: Option<&Path>, command: &str) -> Option<PolicyMatch>`
  - `pub fn append_learned_rule(&self, pattern: &[String], decision: CommandDecision) -> Result<(), String>`
  - `pub fn learn_prefix(command: &str, allow_single_token: bool) -> Option<Vec<String>>`（纯函数，便于测试）
  - 常量 `pub const BANNED_LEARN_PREFIXES: &[&str]`：`bash`, `sh`, `zsh`, `fish`, `cmd`, `cmd.exe`, `powershell`, `powershell.exe`, `pwsh`, `python`, `python3`, `py`, `node`, `nodejs`, `deno`, `bun`, `ruby`, `perl`, `php`, `lua`, `env`, `sudo`, `runas`, `wsl`, `ssh`, `docker`, `kubectl`。

- [ ] **Step 1: 写失败测试**

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn write_rules(dir: &Path, name: &str, yaml: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, yaml).unwrap();
        path
    }

    #[test]
    fn project_rule_can_tighten_user_allow() {
        let config = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        write_rules(config.path(), "command_rules.yaml",
            "version: 1\nrules:\n  - pattern: [\"git\", \"status\"]\n    decision: allow\n");
        std::fs::create_dir_all(workspace.path().join(".rustcode")).unwrap();
        write_rules(&workspace.path().join(".rustcode"), "command_rules.yaml",
            "version: 1\nrules:\n  - pattern: [\"git\", \"status\"]\n    decision: forbidden\n");
        let manager = CommandPolicyManager::new(config.path().to_path_buf());
        let matched = manager.evaluate(Some(workspace.path()), "git status").unwrap();
        assert_eq!(matched.decision, CommandDecision::Forbidden);
    }

    #[test]
    fn invalid_rule_is_skipped_but_others_apply() {
        let config = tempfile::tempdir().unwrap();
        write_rules(config.path(), "command_rules.yaml",
            "version: 1\nrules:\n  - pattern: [\"git\", \"push\"]\n    decision: bogus\n  - pattern: [\"git\", \"status\"]\n    decision: allow\n");
        let manager = CommandPolicyManager::new(config.path().to_path_buf());
        assert_eq!(manager.evaluate(None, "git status").unwrap().decision, CommandDecision::Allow);
        assert!(manager.evaluate(None, "git push").is_none());
    }

    #[test]
    fn oversized_file_is_ignored() {
        let config = tempfile::tempdir().unwrap();
        write_rules(config.path(), "command_rules.yaml", &"#".repeat(70 * 1024));
        let manager = CommandPolicyManager::new(config.path().to_path_buf());
        assert!(manager.evaluate(None, "git status").is_none());
    }

    #[test]
    fn learned_rule_is_persisted_and_deduplicated() {
        let config = tempfile::tempdir().unwrap();
        let manager = CommandPolicyManager::new(config.path().to_path_buf());
        manager.append_learned_rule(&["cargo".into(), "test".into()], CommandDecision::Allow).unwrap();
        manager.append_learned_rule(&["cargo".into(), "test".into()], CommandDecision::Allow).unwrap();
        let matched = manager.evaluate(None, "cargo test --lib").unwrap();
        assert_eq!(matched.matched_pattern, vec!["cargo", "test"]);
        let text = std::fs::read_to_string(config.path().join("command_rules.yaml")).unwrap();
        assert_eq!(text.matches("cargo").count(), 1);
    }

    #[test]
    fn learn_prefix_stops_before_flags() {
        assert_eq!(learn_prefix("git status --short", true), Some(vec!["git".into(), "status".into()]));
        assert_eq!(learn_prefix("cargo test --lib", true), Some(vec!["cargo".into(), "test".into()]));
    }

    #[test]
    fn learn_prefix_refuses_interpreters() {
        assert_eq!(learn_prefix("powershell -Command Get-ChildItem", true), None);
        assert_eq!(learn_prefix("bash -c 'rm -rf /'", true), None);
        assert_eq!(learn_prefix("node -e 'x'", true), None);
    }

    #[test]
    fn learn_prefix_requires_two_tokens_for_allow() {
        assert_eq!(learn_prefix("ls", true), None);
        assert_eq!(learn_prefix("rm -rf /", false), Some(vec!["rm".into()]));
    }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose command_policy_manager`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现管理器**

实现要点：
- `RuleFileRaw { version: u32, rules: Vec<serde_yaml::Value>, learned: Vec<serde_yaml::Value> }`；逐条 `serde_yaml::from_value::<CommandRule>`，失败则 `warn!` 并跳过。`learned` 与 `rules` 合并，`learned` 放在用户规则之后、项目规则之前。
- 读取上限 `const MAX_RULES_BYTES: u64 = 64 * 1024`；超过上限或读取失败时返回空规则并 `warn!`。
- `evaluate` 合并：内置规则 → 用户 `command_rules.yaml` → 用户 `learned` → 项目 `.rustcode/command_rules.yaml` → 项目 `learned`；用 `CommandPolicy::extend`，最后对 `parse_command(command)` 求值。
- 项目规则每次求值读取，不做缓存；shell 调用频率低，且 UI 改文件后立即生效。
- `append_learned_rule` 使用 `<path>.lock` + `fs2::FileExt::lock_exclusive`；读取现有文件、去重（Windows 忽略大小写）、追加、临时文件 + `persist` 原子写入。目录不存在时先 `create_dir_all`。
- `learn_prefix`：`parse_command` 后若 `exact == false` 返回 `None`；首 token 取 basename；若在 `BANNED_LEARN_PREFIXES` 中返回 `None`；`allow_single_token == false` 时只取首 token；否则截取到第一个以 `-` 开头的 token 之前，最多 3 个 token，且至少 2 个 token，否则返回 `None`。

- [ ] **Step 4: 运行确认通过**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose command_policy_manager`
Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git -C .build/goose add crates/goose/src/permission/command_policy_manager.rs crates/goose/src/permission/mod.rs
git -C .build/goose commit -m "feat: load and persist command policy rules"
```

---

### Task 3: 在 PermissionInspector 中执行命令策略

**Files:**
- Modify: `.build/goose/crates/goose/src/permission/permission_inspector.rs`
- Modify: `.build/goose/crates/goose/src/agents/services.rs`
- Modify: `.build/goose/crates/goose/src/agents/state_machine/tool_approval.rs`
- Test: `permission_inspector.rs` 与 `tool_approval.rs` 内联测试

**Interfaces:**
- Consumes: Task 1/2 的 `CommandPolicyManager`, `CommandDecision`, `PolicyMatch`, `is_shell_tool`, `shell_command`。
- Produces:
  - `PermissionInspector::new(permission_manager, providers, session_manager, command_policy: Arc<CommandPolicyManager>)`
  - `PermissionInspector::command_policy: Arc<CommandPolicyManager>`（`pub(crate)`，供 Task 4 使用）
  - `tool_approval.rs` 内部 `fn deny_reason(request_id: &str, inspection_results: &[InspectionResult]) -> String`：优先使用该请求的 `InspectionAction::Deny` 的 `reason`，找不到时回退到 `DECLINED_RESPONSE`。

- [ ] **Step 1: 写失败测试**

在 `permission_inspector.rs` 的测试模块中新增：

```rust
fn shell_request(command: &str) -> ToolRequest {
    ToolRequest {
        id: "req".into(),
        tool_call: Ok(CallToolRequestParams::new("developer__shell")
            .with_arguments(object!({ "command": command }))),
        metadata: None,
        tool_meta: None,
    }
}

async fn inspect_shell(
    mode: GooseMode,
    user_permission: Option<PermissionLevel>,
    rules: &str,
    command: &str,
) -> InspectionAction {
    let dir = tempfile::tempdir().unwrap().keep();
    std::fs::write(dir.join("command_rules.yaml"), rules).unwrap();
    let pm = Arc::new(PermissionManager::new(dir));
    if let Some(level) = user_permission {
        pm.update_user_permission("developer__shell", level);
    }
    let session_manager = Arc::new(crate::session::SessionManager::new(
        tempfile::tempdir().unwrap().keep(),
    ));
    let policy = Arc::new(CommandPolicyManager::new(pm.get_config_path().parent().unwrap().to_path_buf()));
    let inspector = PermissionInspector::new(Arc::clone(&pm), Default::default(), session_manager, policy);
    let mut results = inspector
        .inspect(goose_test_support::TEST_SESSION_ID, &[shell_request(command)], &[], mode)
        .await
        .unwrap();
    results.remove(0).action
}

#[tokio::test]
async fn policy_prompt_becomes_require_approval_with_reason() {
    let action = inspect_shell(
        GooseMode::Approve,
        None,
        "version: 1\nrules:\n  - pattern: [\"git\", \"push\"]\n    decision: prompt\n    justification: shared state\n",
        "git push origin main",
    ).await;
    assert_eq!(action, InspectionAction::RequireApproval(Some(
        "Command policy: shared state (rule: git push)".to_string()
    )));
}

#[tokio::test]
async fn policy_forbidden_denies_even_when_tool_permission_allows() {
    let action = inspect_shell(
        GooseMode::Approve,
        Some(PermissionLevel::AlwaysAllow),
        "version: 1\nrules:\n  - pattern: [\"rm\"]\n    decision: forbidden\n",
        "rm -rf target",
    ).await;
    assert_eq!(action, InspectionAction::Deny);
}

#[tokio::test]
async fn never_allow_tool_is_not_overridden_by_allow_rule() {
    let action = inspect_shell(
        GooseMode::Approve,
        Some(PermissionLevel::NeverAllow),
        "version: 1\nrules:\n  - pattern: [\"git\", \"status\"]\n    decision: allow\n",
        "git status",
    ).await;
    assert_eq!(action, InspectionAction::Deny);
}

#[tokio::test]
async fn auto_mode_denies_prompt_rule() {
    let action = inspect_shell(
        GooseMode::Auto,
        None,
        "version: 1\nrules:\n  - pattern: [\"git\", \"push\"]\n    decision: prompt\n",
        "git push",
    ).await;
    assert!(matches!(action, InspectionAction::Deny));
}
```

在 `tool_approval.rs` 底部新增：

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::tool_inspection::{InspectionAction, InspectionResult};

    fn denial(request_id: &str, reason: &str) -> InspectionResult {
        InspectionResult {
            tool_request_id: request_id.to_string(),
            action: InspectionAction::Deny,
            reason: reason.to_string(),
            confidence: 1.0,
            inspector_name: "permission".to_string(),
            finding_id: None,
        }
    }

    #[test]
    fn deny_reason_uses_policy_reason() {
        let results = vec![denial("req", "Command policy forbids this command")];
        assert_eq!(deny_reason("req", &results), "Command policy forbids this command");
    }

    #[test]
    fn deny_reason_falls_back_to_generic_decline() {
        assert_eq!(deny_reason("req", &[]), DECLINED_RESPONSE);
    }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose permission_inspector`
Expected: FAIL，`PermissionInspector::new` 参数不匹配或 `CommandPolicyManager` 未导入。

- [ ] **Step 3: 实现策略求值与优先级**

实现要点：
- 在 `PermissionInspector` 增加字段 `pub(crate) command_policy: Arc<CommandPolicyManager>`，并导入 `CommandPolicyManager`、`CommandDecision`、`is_shell_tool`、`shell_command`；`Permission` 类型用 `use crate::permission::Permission;` 引入。
- `inspect` 开头：若任一请求是 shell 工具，调用 `self.session_manager.get_session(session_id, false).await` 取 `session.working_dir`；失败则 `None`。只查一次。
- 每个请求在现有 `match goose_mode` 之前先求值：
  ```rust
  let policy_match = request.tool_call.as_ref().ok()
      .filter(|call| is_shell_tool(&call.name))
      .and_then(|call| shell_command(call.arguments.as_ref()))
      .and_then(|command| self.command_policy.evaluate(workspace.as_deref(), &command));
  ```
- 决策映射（按顺序）：
  1. `Forbidden` → `Deny`，reason 为 `Command policy forbids this command: {justification} (rule: {pattern})`。
  2. `Prompt` 且 `goose_mode == Auto` → `Deny`，reason 为 `Command policy requires approval, but auto mode cannot prompt; switch to approve mode or add an allow rule (rule: {pattern})`。
  3. `Prompt` → `RequireApproval(Some("Command policy: {justification} (rule: {pattern})"))`；无 justification 时用 `Command policy requires approval (rule: {pattern})`。
  4. `Allow` → 若 `permission_manager.get_user_permission(tool_name) == Some(NeverAllow)` 则 `Deny`，否则 `Allow`。
  5. 无命中 → 走现有 `match goose_mode` 分支，行为不变。
- 无论 action 是 `Deny` 还是 `RequireApproval`，`InspectionResult.reason` 都设为同一条策略文本；`Prompt` 的文本同时放进 `RequireApproval(Some(...))`，以便 ACP 把它作为审批说明下发。
- `services.rs::create_tool_inspection_manager`：用 `permission_manager.get_config_path().parent()` 构造 `CommandPolicyManager`，传入 `PermissionInspector::new`。
- `tool_approval.rs::check` 的 Deny 分支改为 `ApprovalDecision::Deny { reason: deny_reason(&request.id, &inspection_results) }`；新增 `deny_reason` 按上方接口实现。这样 forbidden 规则的原因会回到模型与工具结果，而不是统一的 `DECLINED_RESPONSE`。
- 更新 `permission_inspector.rs` 测试里旧的 `PermissionInspector::new` 调用，补上 `Arc::new(CommandPolicyManager::new(...))`。

- [ ] **Step 4: 运行确认通过**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose permission_inspector`
Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose tool_approval`
Expected: PASS，且原有工具级权限测试仍通过。

- [ ] **Step 5: 提交**

```powershell
git -C .build/goose add crates/goose/src/permission/permission_inspector.rs crates/goose/src/agents/services.rs crates/goose/src/agents/state_machine/tool_approval.rs
git -C .build/goose commit -m "feat: enforce command policy in permission inspector"
```

---

### Task 4: “始终允许/拒绝”只学习安全前缀

**Files:**
- Modify: `.build/goose/crates/goose/src/tool_inspection.rs`
- Modify: `.build/goose/crates/goose/src/permission/permission_inspector.rs`
- Modify: `.build/goose/crates/goose/src/agents/state_machine/tool_approval.rs`
- Test: `permission_inspector.rs` 与 `tool_approval.rs` 内联测试

**Interfaces:**
- Consumes: Task 2 的 `append_learned_rule`、`learn_prefix`；Task 3 的 `PermissionInspector::command_policy`。
- Produces:
  - `ToolInspectionManager::learn_command_rule(&self, request: &ToolRequest, permission: &Permission) -> bool`
  - `PermissionInspector::learn_command_rule(&self, request: &ToolRequest, permission: &Permission) -> bool`

- [ ] **Step 1: 写失败测试**

在 `permission_inspector.rs` 测试模块加入：

```rust
#[test]
fn always_allow_shell_learns_prefix_not_tool_permission() {
    let dir = tempfile::tempdir().unwrap().keep();
    let pm = Arc::new(PermissionManager::new(dir.clone()));
    let policy = Arc::new(CommandPolicyManager::new(dir));
    let inspector = PermissionInspector::new(
        Arc::clone(&pm), Default::default(),
        Arc::new(crate::session::SessionManager::new(tempfile::tempdir().unwrap().keep())),
        Arc::clone(&policy),
    );
    let request = shell_request("git status --short");
    assert!(inspector.learn_command_rule(&request, &Permission::AlwaysAllow));
    assert_eq!(pm.get_user_permission("developer__shell"), None);
    assert!(policy.evaluate(None, "git status -s").is_some());
}

#[test]
fn always_allow_interpreter_learns_nothing_and_does_not_broaden() {
    let dir = tempfile::tempdir().unwrap().keep();
    let pm = Arc::new(PermissionManager::new(dir.clone()));
    let policy = Arc::new(CommandPolicyManager::new(dir));
    let inspector = PermissionInspector::new(
        Arc::clone(&pm), Default::default(),
        Arc::new(crate::session::SessionManager::new(tempfile::tempdir().unwrap().keep())),
        Arc::clone(&policy),
    );
    let request = shell_request("powershell -Command Get-ChildItem");
    assert!(inspector.learn_command_rule(&request, &Permission::AlwaysAllow));
    assert_eq!(pm.get_user_permission("developer__shell"), None);
    // 内置的 powershell prompt 规则仍会命中，但没有学习到任何 allow 前缀
    assert_eq!(
        policy.evaluate(None, "powershell -Command Get-ChildItem").unwrap().decision,
        CommandDecision::Prompt
    );
}

#[test]
fn learn_command_rule_returns_false_for_non_shell_tools() {
    let dir = tempfile::tempdir().unwrap().keep();
    let pm = Arc::new(PermissionManager::new(dir.clone()));
    let policy = Arc::new(CommandPolicyManager::new(dir));
    let inspector = PermissionInspector::new(
        Arc::clone(&pm), Default::default(),
        Arc::new(crate::session::SessionManager::new(tempfile::tempdir().unwrap().keep())),
        Arc::clone(&policy),
    );
    let request = ToolRequest {
        id: "req".into(),
        tool_call: Ok(CallToolRequestParams::new("developer__write")
            .with_arguments(object!({ "path": "a.txt", "content": "x" }))),
        metadata: None,
        tool_meta: None,
    };
    assert!(!inspector.learn_command_rule(&request, &Permission::AlwaysAllow));
}

#[test]
fn always_allow_builtin_prompt_command_learns_nothing() {
    let dir = tempfile::tempdir().unwrap().keep();
    let pm = Arc::new(PermissionManager::new(dir.clone()));
    let policy = Arc::new(CommandPolicyManager::new(dir));
    let inspector = PermissionInspector::new(
        Arc::clone(&pm), Default::default(),
        Arc::new(crate::session::SessionManager::new(tempfile::tempdir().unwrap().keep())),
        Arc::clone(&policy),
    );
    let request = shell_request("git reset --hard");
    assert!(inspector.learn_command_rule(&request, &Permission::AlwaysAllow));
    assert_eq!(
        policy.evaluate(None, "git reset --hard").unwrap().decision,
        CommandDecision::Prompt
    );
    assert!(policy.evaluate(None, "git reset --soft").is_none());
}
```

`on_confirmation` 中新增的一行调用由 `learn_command_rule` 的返回值覆盖：返回 `true` 时提前结束，返回 `false` 时继续走原有工具级更新。非 shell 工具返回 `false`，因此 `developer__write` 等仍按原行为写入 `permission.yaml`。

- [ ] **Step 2: 运行确认失败**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose permission_inspector`
Expected: FAIL，方法不存在。

- [ ] **Step 3: 实现学习路径**

实现要点：
- `ToolInspectionManager` 增加：
  ```rust
  pub fn learn_command_rule(&self, request: &ToolRequest, permission: &Permission) -> bool {
      self.get_permission_inspector()
          .is_some_and(|inspector| inspector.learn_command_rule(request, permission))
  }
  ```
  并在 `tool_inspection.rs` 增加 `use crate::permission::Permission;`。
- `PermissionInspector::learn_command_rule`：
  - 非 shell 工具返回 `false`。
  - `AlwaysAllow` → `learn_prefix(command, true)`；`AlwaysDeny` → `learn_prefix(command, false)`；其他返回 `false`。
  - 学习前先对完整命令求值内置规则；若 `AlwaysAllow` 且命中内置 `Prompt` / `Forbidden`，返回 `true` 但不写文件，避免把 `git reset --hard` 放宽成 `git reset`。`AlwaysDeny` 不受此限制，仍学习 `forbidden` 前缀（这是收紧）。
  - `None`（解释器/复合命令/前缀太短）时：`AlwaysAllow` 返回 `true` 但不写文件，并 `tracing::warn!`；`AlwaysDeny` 返回 `false`，让 `on_confirmation` 退回工具级 `NeverAllow`（拒绝更多是安全的，放行更多不是）。
  - `append_learned_rule` 失败时：`AlwaysAllow` 返回 `true`（不退化成整工具放行）；`AlwaysDeny` 返回 `false`（退回整工具拒绝）。
  - 成功写入返回 `true`。
- `tool_approval.rs::on_confirmation` 在现有工具级更新之前：
  ```rust
  if self.tool_inspection_manager.learn_command_rule(request, permission) {
      return Ok(());
  }
  ```
  其余 `AlwaysAllow` / `AlwaysDeny` 逻辑保持不变。

- [ ] **Step 4: 运行确认通过**

Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose permission_inspector`
Run: `$env:GOOSE_DISABLE_KEYRING='1'; cargo test --manifest-path .build/goose/Cargo.toml -p goose tool_approval`
Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git -C .build/goose add crates/goose/src/tool_inspection.rs crates/goose/src/permission/permission_inspector.rs crates/goose/src/agents/state_machine/tool_approval.rs
git -C .build/goose commit -m "feat: learn command prefixes from approval decisions"
```

---

### Task 5: 在 RustCode 审批界面显示策略原因

**Files:**
- Modify: `ui/src/state/store.ts`
- Modify: `ui/src/components/PermissionDialog.tsx`
- Test: `ui/src/state/permission.test.ts`、`ui/src/components/PermissionDialog.test.tsx`

**Interfaces:**
- Consumes: ACP `RequestPermissionRequest.toolCall.content` 中的文本块（内置智能体后端已把 `RequireApproval` 的 reason 放进这里）。
- Produces:
  - `AppState.permission` 增加 `description?: string`
  - `PermissionDialogProps.permission` 增加 `description?: string`

- [ ] **Step 1: 写失败测试**

在 `PermissionDialog.test.tsx` 增加：

```tsx
it("shows the policy description above the raw input", () => {
  render(
    <PermissionDialog
      permission={{
        title: "执行命令",
        options: [{ optionId: "allow_once", name: "允许一次", kind: "allow_once" }],
        details: '{"command":"git push"}',
        description: "Command policy: shared state (rule: git push)",
      }}
      onAllow={() => {}}
      onReject={() => {}}
    />,
  );
  expect(screen.getByText(/shared state/)).toBeInTheDocument();
});
```

在 `permission.test.ts` 增加一个用例：构造带 `content: [{ type: "content", content: { type: "text", text: "policy reason" } }]` 的 `toolCall`，触发 `onPermissionRequest`，断言 `state.permission.description === "policy reason"`。

- [ ] **Step 2: 运行确认失败**

Run: `npm --prefix ui test -- --run src/components/PermissionDialog.test.tsx src/state/permission.test.ts`
Expected: FAIL，`description` 未渲染/未保存。

- [ ] **Step 3: 实现**

- `store.ts`：在 permission 状态对象里增加 `description`；新增
  ```ts
  function textFromToolCallContent(content: unknown): string | undefined
  ```
  遍历数组，读取 `block.type === "content" && block.content?.type === "text"` 的 `text`，拼接并 trim；空串返回 `undefined`。
- 在 `onPermissionRequest` 的 `syncPermissionState` 里设置 `description: textFromToolCallContent(first.request.toolCall?.content)`。
- `PermissionDialog.tsx`：在标题与 `details` 之间渲染：
  ```tsx
  {permission.description ? (
    <p className="mt-2 rounded-md bg-muted px-3 py-2 text-sm text-foreground">
      {permission.description}
    </p>
  ) : null}
  ```

- [ ] **Step 4: 运行确认通过**

Run: `npm --prefix ui test -- --run src/components/PermissionDialog.test.tsx src/state/permission.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git add ui/src/state/store.ts ui/src/components/PermissionDialog.tsx ui/src/components/PermissionDialog.test.tsx ui/src/state/permission.test.ts
git commit -m "feat: show command policy reasons in approval dialog"
```

---

### Task 6: 导出补丁、更新说明、整体验证

**Files:**
- Create: `patches/goose/0006-command-policy.patch`
- Modify: `patches/goose/README.md`
- Modify: `README.md`
- Test: 全量目标测试 + 构建脚本

**Interfaces:**
- Consumes: Task 1–4 在 `.build/goose` 中的提交；Task 5 的 UI 改动。
- Produces: 可重复应用的补丁与文档。

- [ ] **Step 1: 格式化并导出补丁**

先确认 `.build/goose` 没有不想导出的改动（`git -C .build/goose status`）。运行格式化，只提交本次涉及的文件：

```powershell
cargo fmt --manifest-path .build/goose/Cargo.toml
git -C .build/goose status --short
```

若 `status` 出现本次文件之外的改动，先查明原因，不要一并提交。然后：

```powershell
git -C .build/goose add crates/goose/src/permission crates/goose/src/agents/services.rs crates/goose/src/tool_inspection.rs crates/goose/src/agents/state_machine/tool_approval.rs
git -C .build/goose commit -m "chore: format command policy changes"
git -C .build/goose diff v1.61.1..HEAD > patches/goose/0006-command-policy.patch
```

检查补丁只包含预期文件：

```powershell
Select-String -Path patches/goose/0006-command-policy.patch -Pattern '^diff --git'
```

Expected：`permission/command_policy.rs`、`permission/command_policy_manager.rs`、`permission/mod.rs`、`permission_inspector.rs`、`agents/services.rs`、`tool_inspection.rs`、`tool_approval.rs`。

- [ ] **Step 2: 用构建脚本重置并应用全部补丁**

```powershell
powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy
```

Expected：依次打印 `Applying 0001...`、`0002...`、`0003...`、`0004-capability...`、`0005...`、`0006...`，最后 `goose fork ready`。若 `0006` 冲突，回到 Task 1–4 修正后重新导出；不要修改 `0001..0005`。

- [ ] **Step 3: 在全部补丁之上运行测试**

```powershell
$env:GOOSE_DISABLE_KEYRING='1'
cargo test --manifest-path .build/goose/Cargo.toml -p goose command_policy
cargo test --manifest-path .build/goose/Cargo.toml -p goose command_policy_manager
cargo test --manifest-path .build/goose/Cargo.toml -p goose permission_inspector
cargo test --manifest-path .build/goose/Cargo.toml -p goose tool_approval
```

Expected：全部 PASS。

- [ ] **Step 4: 格式与编译检查**

```powershell
cargo fmt --manifest-path .build/goose/Cargo.toml --check
cargo clippy --manifest-path .build/goose/Cargo.toml -p goose --all-targets -- -D warnings
powershell -File scripts/build-goose.ps1
```

Expected：`fmt` 无输出；`clippy` 无 warning；构建成功并输出 `goose fork ready`。

- [ ] **Step 5: 更新文档**

`patches/goose/README.md` 增加一段：

```markdown
## 0006 命令级审批

规则文件：
- 用户级：`%APPDATA%\Block\goose\config\command_rules.yaml`
- 项目级：`<workspace>\.rustcode\command_rules.yaml`

决策：`allow` / `prompt` / `forbidden`；最严格者优先。
“始终允许/拒绝”只学习安全前缀，不学习 shell/解释器前缀。
```

`README.md` 增加一节“命令规则”，说明：
- 规则文件位置与 schema；
- `allow` / `prompt` / `forbidden` 的优先级；
- `auto` 模式下 `prompt` 规则会转为拒绝；
- “始终允许/拒绝”只记住安全前缀，shell/解释器前缀不会被记住。

不要把这条能力写成已完成的安全沙箱：它仍依赖用户审批，不是隔离执行。

- [ ] **Step 6: 最终提交**

```powershell
git add patches/goose/0006-command-policy.patch patches/goose/README.md README.md
git commit -m "feat: add command-level approval policy to goose"
```

---

## Self-Review

**1. Spec coverage:** §7.3 的“每个工具可按工作区设为允许/询问/拒绝”“命令按风险分级”“本次允许 / 本工作区始终允许该前缀”分别由 Task 1–3（规则与求值）、Task 4（学习前缀）、Task 2（项目级规则文件）覆盖；审批界面显示原因由 Task 5 覆盖。

**2. Step scan:** 每个步骤都有单一可检查结果；实现步骤只给签名、匹配语义和决策顺序，不写完整函数体。

**3. Type consistency:** `CommandDecision`、`CommandRule`、`PolicyMatch`、`CommandPolicyManager::evaluate`、`learn_command_rule` 的签名在 Task 1–4 中保持一致；`PermissionInspector::new` 的四参数形式在 Task 3 一次性更新所有调用点。

**4. Review Focus:** 复合命令（Task 1 `composite_command_matches_embedded_rule`）、显式拒绝（Task 3 `never_allow_tool_is_not_overridden_by_allow_rule`）、始终允许不扩权（Task 4 `always_allow_interpreter_learns_nothing_and_does_not_broaden`）、坏规则文件（Task 2 `invalid_rule_is_skipped_but_others_apply` / `oversized_file_is_ignored`）、Windows 路径与大小写（Task 1 `windows_path_and_case_are_normalized`）均已有测试。

**5. Proportion:** 计划覆盖两个新文件与五个现有文件的改动，代码块主要是测试断言与签名，未把实现体写成流水账。

**未覆盖（后续任务）：** 规则编辑器 UI（在设置页增删规则）、按工作区切换规则的图形化入口、以及真正的执行沙箱。本计划先提供文件规则 + 审批原因 + 学习前缀。

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- 命令级 allow / prompt / forbidden 审批，并显示命中的规则与原因（Task 3、5）。
- 「始终允许/拒绝」只学习安全前缀，不把整个 shell 工具永久放行（Task 4）。
