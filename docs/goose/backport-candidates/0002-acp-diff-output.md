# 0002 ACP 差异输出（acp-diff-output）回推候选

> 基线说明（2026-12-25）：本说明的证据在 `v1.62.0` 上采集。当前固定基线已升级为 `v1.63.0`（`b36eb94`），本补丁在 v1.63.0 构建中仍按序应用成功，且在 `v1.64.0` 上也仍可应用（未出现在兼容检查失败清单内）。


- 补丁：`patches/goose/0002-acp-diff-output.patch`（250 行，2 个文件）
- 上游提交：`12226d47d49606fae384e3e212c68f08ef862454`（tag `v1.62.0`）
- 结论：**可回推**（有条件）。在固定提交上干净应用，受影响模块与整 crate 测试均无新增失败；
  但「按 `structured_content` 的 `path`/`newText` 键推断 Diff」是一个松约定，上游评审可能要求
  更显式的标记。

## 应用结果

```text
$ git apply --check -v ../../patches/goose/0002-acp-diff-output.patch
Checking patch crates/goose/src/acp/server/tool_calls/conversion.rs...
Checking patch crates/goose/src/agents/platform_extensions/developer/edit.rs...
$ git apply ../../patches/goose/0002-acp-diff-output.patch
APPLIED
$ git status --porcelain
 M crates/goose/src/acp/server/tool_calls/conversion.rs
 M crates/goose/src/agents/platform_extensions/developer/edit.rs
```

## 补丁摘要

1. `developer/edit.rs`：`file_write_with_cwd` 与 `file_edit_with_cwd` 在成功时额外填充
   `CallToolResult.structured_content`（MCP 既有字段）：
   - write：`{"path": <解析后的绝对路径>, "oldText": <旧文件内容或 null>, "newText": <写入内容>}`；
   - edit：`{"path": ..., "oldText": <整份旧文件内容>, "newText": <整份新文件内容>}`。
   3 个既有单测补了 `structured_content` 断言（新建文件 `oldText` 为 null、覆盖写与替换写各断言
   old/new 内容）。
2. `acp/server/tool_calls/conversion.rs`：新增 `diff_from_structured_content`，把工具结果
   `structured_content` 中同时具备 `path` 与 `newText`（可选 `oldText`）的对象转成 ACP schema 里
   既有的 `ToolCallContent::Diff`，追加到 `build_tool_call_content` 的 content 列表末尾。
   新增 1 个单测 `includes_diff_content_from_structured_output`。

未新增协议字段、未引入自定义 `_meta` 键：`Diff` 是 `agent-client-protocol-schema` 里已有的类型，
`structured_content` 是 MCP 标准字段。

## 行为变化

- `developer__write` / `developer__edit` 成功后，工具结果多出一个机器可读的
  `structured_content`；所有 ACP 客户端（不限于 Zoder）收到 `ToolCallContent::Diff`，可在界面上
  直接渲染文件差异，而不再只能解析文本。
- 任何工具只要返回的 `structured_content` 里带 `path` + `newText`，都会被当 diff 渲染（见“风险”）。
- 新增序列化负担：`oldText`/`newText` 是整份文件内容，大文件编辑会让 ACP 通知体量翻倍。
- `structured_content` 也会被送进 MCP 层，模型/客户端在原有文本之外多看到一份结构化副本。

## 触及文件

| 文件 | 性质 |
|---|---|
| `crates/goose/src/acp/server/tool_calls/conversion.rs` | 新增 `diff_from_structured_content` + 1 个单测 |
| `crates/goose/src/agents/platform_extensions/developer/edit.rs` | 两个工具填充 `structured_content` + 3 个测试补断言 |

上游既有文件，无新模块、无新依赖；`diff_from_structured_content` 为私有函数。

## 测试证据

环境同 0001（固定提交自带 1.99.0 工具链、`--offline`、`CARGO_TARGET_DIR` 在仓库外、
`AWS_LC_SYS_PREBUILT_NASM=1` 规避 Windows 缺 NASM）。

1. 受影响 ACP 转换模块：

```text
$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib acp::server::tool_calls::conversion
test acp::server::tool_calls::conversion::tests::tool_call_update_fields_from_response::includes_diff_content_from_structured_output ... ok
...（其余 36 个 conversion 测试均 ok）
test result: ok. 37 passed; 0 failed; 0 ignored; 0 measured; 2132 filtered out; finished in 0.00s
```

（基线同一过滤器是 36 个测试；`includes_diff_content_from_structured_output` 只存在于打补丁后。）

2. 受影响 edit 工具模块：

```text
$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib agents::platform_extensions::developer::edit
test result: ok. 12 passed; 0 failed; 0 ignored; 0 measured; 2157 filtered out; finished in 0.01s
```

其中 `test_file_write_new`、`test_file_write_overwrite`、`test_file_edit_single_match` 三个用例
被补丁追加了 `structured_content` 断言，全部通过。

3. `goose` crate 全量 lib 测试，打补丁前后对照：

```text
$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib          # 打补丁后（干净树 + 0002）
test result: FAILED. 2131 passed; 38 failed; 0 ignored; 0 measured; 0 filtered out; finished in 43.54s

$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib          # 干净树（同一提交，无补丁）
test result: FAILED. 2130 passed; 38 failed; 0 ignored; 0 measured; 0 filtered out; finished in 50.04s
```

- 通过数 +1 = 新增的 `includes_diff_content_from_structured_output`；失败数不变（38 → 38）。
- 两次运行的失败名单 `diff` 为空，失败集合完全相同（固定提交在 Windows 上的既有失败）。

## Zoder 专属依赖

无。全文检索 `ZODER_`/`broker`/`worktree`/`trust`/`builtins/`/`tauri`/`localhost:`/`X-Secret-Key`/
`SECRET_ENV` 仅命中 1 次 `TRUST`，出现在补丁上下文行 `TRUSTED_TOOL_UPDATE_META_KEY`（上游既有
常量），不是补丁引入的语义。未依赖任何前置 Zoder 补丁。

## 已发布的上游 issue（2026-12-25）

- issue：[#14541 ACP: emit ToolCallContent::Diff for developer__write and developer__edit results](https://github.com/aaif-goose/goose/issues/14541)
- 发布文本按 goose 的 feature request 模板从下方草案改写（问题/期望结果/可能方案/额外上下文），不含代码级实现细节；草案原文保留于下。

### 原草案（发布前，PR 描述体）

> **Title:** feat(acp): emit `ToolCallContent::Diff` for `developer__write` / `developer__edit`
>
> ACP already defines a `Diff` tool-call content variant, but goose never emits it: clients can only
> show the `Wrote path (N lines)` / `Edited path (a -> b lines)` text and must re-read the file to
> render a diff. This PR has the two developer edit tools attach MCP `structured_content`
> (`path`, `oldText`, `newText`) on success and converts any tool result carrying `path` + `newText`
> into `ToolCallContent::Diff` in the ACP conversion layer. No protocol changes, no custom `_meta`
> keys; one conversion test and three strengthened tool tests. Open question for reviewers: should the
> trigger be the plain `path`/`newText` keys (as here) or a dedicated marker so unrelated tools cannot
> be mistaken for diffs?

## 风险

- **松约定导致误判**：`diff_from_structured_content` 只看 `path` + `newText` 两个键，任何第三方
  MCP 工具返回同名键都会被渲染成 diff。上游可能要求改用显式标记（例如
  `_meta.goose.diff` 或 `{"kind": "diff", ...}`）。替代方案：只在 `conversion.rs` 侧从文本解析，
  或要求工具填第三个键。
- **体积**：`oldText`/`newText` 是整份文件内容；编辑大文件（如 5 MB 的日志/生成的 JSON）时，
  ACP 通知与 `structured_content` 会携带约 2 倍文件大小的数据。提案里应说明是否要加截断
  （例如只对小于 N KB 的文件发 diff）。
- **绝对路径外泄**：`path` 是 `resolve_path` 之后的绝对路径（`display_path`），会把工作目录结构
  带进客户端；对本地客户端无碍，但若将来有远程 ACP 场景需要另行评估。
- **非 UTF-8 文件**：write 的 `oldText` 来自 `fs::read_to_string(...).ok()`，二进制/非 UTF-8 旧文件
  得不到 `oldText`（此时客户端只能看到纯新增）；属可接受的降级，但提案应说明。
- **`structured_content` 的额外消费方**：MCP 侧也会看到该字段，若有下游依赖“`structured_content`
  为空表示无结构化输出”的假设需检查（本仓库内未见此类假设，测试全绿）。
