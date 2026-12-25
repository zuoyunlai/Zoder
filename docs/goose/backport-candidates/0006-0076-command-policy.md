# 0006 + 0076 命令级权限（command-policy）上游对接草案

- 补丁：`patches/goose/0006-command-policy.patch`（+1517/-3，7 个文件）、`patches/goose/0076-command-policy-hardening.patch`（+211/-7，2 个文件）
- 上游提交（本仓固定基线）：`360f14ee4502bc815f57a632632dd516c983e816`（tag `v1.64.0`）
- 对应上游线程：[aaif-goose/goose#11399](https://github.com/aaif-goose/goose/issues/11399) "Fine-grained shell permissions: regex-based allow/ask/deny rules for commands under the developer extension's shell tool"（OPEN，维护者 `jbg` 已给出收敛方向）
- 结论：**不能按现状提 PR**。上游已定的设计与本补丁在四个具体点上分叉；本仓能提供的是**测试向量与负面样例**，而不是实现。这是本仓对该线程最有价值的贡献形式。

## 上游线程的已定方向（2026-08-20 起，2026-12-25 回读）

维护者 `jbg` 在线程末尾收敛为：

> Let's proceed with native rules for `developer__shell`, stored separately from SmartApprove state and loaded as a fixed session snapshot. An explicitly configured policy that can't be loaded must block shell execution.
> For the first version, match regexes against the entire command. Restrict automatic allows to commands we can confidently identify as simple. Compound commands and unrecognised syntax should require approval unless explicitly denied.

即四条硬约束：

1. 规则原生内置于 `developer__shell`；
2. 人类规则与 SmartApprove 运行时状态**分文件**，按**每会话固定快照**加载；
3. 显式配置的策略**加载失败必须阻断** shell 执行（fail-closed）；
4. v1 用**整串正则**匹配；自动放行只给能确认为简单命令；复合命令与无法识别的语法默认需审批。

线程里另有两个被多方复述的现状事实（与本仓的实现无关，属上游缺陷）：

- `PermissionManager::new`（`crates/goose/src/config/permission.rs`）在文件缺失时回退空表 → 每次查询返回 `None`，全部落到 SmartApprove 分类器；`rm` 掉策略文件等于静默移除全部规则；
- `GOOSE_PATH_ROOT` 整体搬迁配置目录，策略快照与配置根未原子绑定。

## 本仓实现与上游方向的四个分叉

| 点 | 上游已定方向 | 本仓 0006+0076 现状 | 差距性质 |
|---|---|---|---|
| 匹配方式 | 整串正则 | token 前缀序列匹配（`shell_words::split` + 逐 token 相等），非正则 | 表达力不同：正则能写 `rm\s+-[a-z]*r[a-z]*f`，本仓只能写固定 token 序列 |
| 复合命令 | 需分段求值、每段独立判定、聚合取最严 | 整串切出 token 流；`parsed.exact` 为 false 时**禁止自动放行**（`evaluate` 把 Allow 降级为 Prompt），prompt/forbidden 规则**扫描每个 token 位置** | 结论方向一致（本仓更保守），但不是分段求值：无法表达“`git status` 段放行、`git push` 段拒绝” |
| 策略缺失 | 显式配置后加载失败必须阻断（fail-closed） | `load_rule_file` 对缺失/超限/解析失败一律回退空规则（fail-open），并 `warn!` 记日志 | **直接冲突**，且本仓同样存在 fail-open |
| 规则文件与运行时分文件 | 人类规则独立文件、按会话固定快照 | 规则在 `command_rules.yaml`（用户级）与项目级 `.zoder/command_rules.yaml`，与 goose 的 `permission.yaml` 分离 ✅；但**每次 evaluate 重新读文件**（无会话快照）且「始终允许」会把学到的规则写回人类规则文件 | 与上游“策略完整性”关切同型：agent 可改写人类策略文件 |

## 本仓已具备、可直接贡献上游的内容

`crates/goose/src/permission/command_policy.rs` 与 `command_policy_manager.rs` 里有 19 + 13 条单测，其中若干条正好是上游线程在讨论但没有结论的负面向量，可作为上游回归用例的候选：

| 本仓单测 | 对应上游讨论里的关切 |
|---|---|
| `wrapper_commands_cannot_hide_destructive_programs` | N2：`bash -c "git status && rm -rf ~/"` 的载荷藏在允许的包装里 |
| `git_config_override_is_caught_behind_global_options` | N4：`git --no-pager -c core.fsmonitor=evil.cmd log`，`-c` 不紧跟程序名 |
| `allow_rule_does_not_auto_approve_composite_commands` | 复合命令不得被允许规则整体放行 |
| `prompt_rules_scan_every_token_position` | `find . -exec rm {} +` 把破坏性程序藏在命令中部 |
| `allow_rules_stay_anchored_to_the_program_token` | 学到的 allow 不得为用户没输入的程序背书 |
| `strictest_decision_wins` / `forbidden_beats_allow_for_the_same_pattern` | deny > ask > allow 的严格度序 |
| `builtin_prompt_cannot_be_overridden_by_allow` | 内置规则是用户 allow 不能覆盖的硬底线 |
| `learn_prefix_refuses_to_interpreters` / `learn_prefix_stops_before_flags` | 「始终允许」不学习 shell/解释器前缀、不越过后续 flag |
| `invalid_rule_is_skipped_but_others_apply` / `oversized_file_is_ignored` | 规则文件异常时的降级行为（本仓是 fail-open，与上游要求相反，见上表） |

另有一处本仓实现细节可作为上游「无法识别的语法默认需审批」的具体候选：**结构化检查**（`structural_prompt`）。它不靠 token 模式，而是识别两类形态并直接给 Prompt 判定：

- `git` 后任意位置出现 `-c` 或 `-c<键>=<值>`（含 `git --no-pager -c ... log` 这类全局选项在前的情况）；
- `find` 的 `-exec` / `-execdir`。

对应上游讨论里 N4 与「包装命令」的关切。

## 触及文件

`0006`：`agents/services.rs`、`agents/state_machine/tool_approval.rs`、`permission/command_policy.rs`（新增）、`permission/command_policy_manager.rs`（新增）、`permission/mod.rs`、`permission/permission_inspector.rs`、`tool_inspection.rs`。
`0076`：`permission/command_policy.rs`、`permission/command_policy_manager.rs`。

## Zoder 专属依赖（提 PR 前必须剥离或重做）

- 用户级规则文件路径 `<config>/command_rules.yaml` 与项目级 `<workspace>/.zoder/command_rules.yaml`（项目级只能收紧）；
- 「始终允许/始终拒绝」的**审批学习**（把用户选择写回规则文件并去重）；
- 内置规则表里与 Zoder 交付形态绑定的条目（`iex`、`start-process`、`npx` 等的解释器清单）与 `git push -f`、`git branch -d` 等产品化内置底线；
- 与 `permission.yaml` 工具级权限的优先级耦合（`forbidden` 恒拒绝，即使工具被设为 always_allow）。

## 已发布的上游评论（2026-12-25）

发布地址：[#11399 issuecomment-8057529472](https://github.com/aaif-goose/goose/issues/11399#issuecomment-8057529472)。做法是按草稿以评论形式贡献测试向量与 fail-open 缺陷确认，未提实现 PR。发布文本比下列草稿多一段收尾说明（`get_user_permission` 与 `get_smart_approve_permission` 读同一份 `permission_map`，因此规则分族是存储拆分而不只是快照）。以下为发布前的草稿原文，保留作记录。

> **建议形式：给 #11399 追加一条评论，贡献测试向量与负面样例，不提交实现 PR。**
>
> 标题建议：`Test vectors for compound commands, wrapper payloads and git config overrides`
>
> We run a Windows-first agent on top of goose and implemented the same allow/ask/deny command policy shape. We are not submitting an implementation PR, because the design settled in this thread (native rules, per-session snapshot, fail-closed, whole-command regex) diverges from ours in four places — token-prefix matching instead of regex, whole-string tokenization instead of per-segment evaluation, fail-open rule loading, and a learn-from-approval loop that writes back into the human rule file.
>
> What we can contribute is the negative corpus we already encode as unit tests, which overlaps the vectors discussed here:
>
> - destructive program hidden behind an allowed wrapper (`bash -c "git status && rm -rf ~/"`),
> - `git -c` override not adjacent to the program name (`git --no-pager -c core.fsmonitor=evil.cmd log`),
> - destructive program in the middle of the command (`find . -exec rm {} +`),
> - a compound command matching an allow rule must not be auto-approved,
> - deny > ask > allow precedence, and builtin rules that a user `allow` cannot override.
>
> Two implementation notes that may be useful for the v1 design:
>
> 1. A structural check that does not rely on token patterns catches the `git -c` / `find -exec` forms: detect `-c` or `-c<key>=<value>` anywhere after the `git` program token, and `-exec` / `-execdir` after `find`. This covers cases where the flag is not adjacent to the program name.
> 2. For "compound commands and unrecognised syntax should require approval", we found it simpler and safer to invert the default: any command that is not a single simple invocation is never auto-allowed, even when an allow rule matches somewhere in it.
>
> One thing we would flag as a defect regardless of the final design: with a missing policy file, `PermissionManager::new` falls back to an empty map, so every lookup returns `None` and evaluation falls through to SmartApprove. Deleting the policy file therefore silently removes all rules. This thread's "an explicitly configured policy that can't be loaded must block shell execution" cannot be implemented on top of that fallback.

## 后续落地（2026-12-25 晚）

- 第三方 `DSHCorrectover`（非维护者，NONE）回复确认了 fail-open 等三点，并索取公开向量语料。已追问其 corpus/registry 的公开地址、维护者与 license（仍无公开链接）。
- **Public gist**（5 个单例 YAML + README）：https://gist.github.com/zuoyunlai/3c76ac3b1512d884fb1da92d838c2829
  - 本地源文件：`docs/goose/backport-candidates/vectors-11399/`
  - 期望值按上游 v1 语义书写：01–04 为 `ask`（整串锚定 deny 匹配不到包装内的破坏性程序；靠 `is_simple` 字符白名单兜底），05（`deny > ask > allow` 优先级）为 `deny`；与早先 N1–N4 表的 `deny` 口径不同，已在回复中向 DSHCorrectover 更正为「四条 ask」。
  - 第 5 条后半句「内置 prompt 规则不能被用户 allow 覆盖」在 PR #14415 无内置规则表，记为不适用。
- **回复 DSHCorrectover**：https://github.com/aaif-goose/goose/issues/11399#issuecomment-8066999750
- **PR #14415 review comment（COMMENTED）**：https://github.com/aaif-goose/goose/pull/14415#pullrequestreview-6507878588
  - 对照 `shell_policy.rs` @ `5cff8c5`：整串锚定、非 simple→ask、`max()` 优先级与 jbg 方向一致；五向量按逻辑模型重放全中（未跑 Rust 测试，评论中已注明 by inspection）。
  - 两点观察：① 01–04 落到 ask 仅因 `is_simple` 字符白名单，02–04 的 allow 正则已命中原始串，放宽白名单（如允许 `=`）会直接变 allow；② `git submodule foreach rm -rf target` 全为字母/空格/连字符，`is_simple()` 为真，`git\s+.*` allow 会放行，但它会在每个 submodule 执行 shell 命令——已作为问题提给作者，待回复。
  - 上游缺陷陈述对新 PR 的适用范围：PR 未改 `config/permission.rs`，新增的 `ShellPolicy` 走独立 `GOOSE_SHELL_POLICY` 且 fail-closed；该 fail-open 缺陷仅对工具级 `permission.yaml` 仍成立。

## 风险

- **提实现 PR 会被拒**：上游已定设计与本补丁四处冲突，直接提 PR 只会消耗维护者注意力。可行形式是贡献测试向量或结构性发现。
- **fail-open 是上游既有缺陷**：本仓补丁同样是 fail-open（`load_rule_file` 异常回退空规则）。若上游按 fail-closed 重做加载路径，本仓需同步改造自己的规则加载（Zoder 侧同样是安全边界，不宜长期与上游分叉）。
- **「始终允许」的学习机制与上游策略完整性冲突**：上游明确担心 agent 改写人类策略文件；若上游引入固定快照 + 分文件，本仓的学习写回机制需要重新定位（例如学习结果落到独立的运行时文件而非人类规则文件）。
- **本仓分叉的代价**：若上游接受本仓测试向量但按自己的设计实现，本仓 0006+0076 仍需保留并在升级时适配，短期内不会因为上游进展而减少维护量。
