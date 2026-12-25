# 0003 工具参数修复（tool-argument-repair）回推候选

> 基线说明（2026-12-25）：本说明的证据在 `v1.62.0` 上采集。当前固定基线已升级为 `v1.63.0`（`b36eb94`），本补丁在 v1.63.0 构建中仍按序应用成功，且在 `v1.64.0` 上也仍可应用（未出现在兼容检查失败清单内）。


- 补丁：`patches/goose/0003-tool-argument-repair.patch`（136 行，2 个文件）
- 上游提交：`12226d47d49606fae384e3e212c68f08ef862454`（tag `v1.62.0`）
- 结论：**可回推**。在固定提交上 `git apply --check` 通过，受影响 crate 测试通过，无 Zoder 专属依赖。

## 应用结果

在 `G:/Zoder/.worktrees/structural-improvements/.build/upstream-goose`（`git rev-parse HEAD` = `12226d47d49606fae384e3e212c68f08ef862454`，工作区干净）执行：

```text
$ git apply --check ../../patches/goose/0003-tool-argument-repair.patch
CHECK OK
$ git apply ../../patches/goose/0003-tool-argument-repair.patch
APPLIED
$ git status --porcelain
 M crates/goose/src/agents/state_machine/ops_toolcalling.rs
 M crates/oi-kit-provider-types/src/json.rs
```

## 补丁摘要

1. `crates/oi-kit-provider-types/src/json.rs`：在既有 `safely_parse_json` 的多候选修复链上，先对输入做
   两层归一化再试解析：
   - `normalize_smart_quotes`：把 U+201C/U+201D 换成 `"`、U+2018/U+2019 换成 `'`；
   - `repair_trailing_commas`：扫描并删除紧邻 `}`/`]` 的尾逗号（字符串内不处理，处理 `\` 转义）；
   - `strip_outer_quotes`：若整体被一对双引号包住则剥掉外层引号。
   归一化后的串再与既有 `repair_truncated_json`、`json_escape_control_chars_in_string` 组合成
   新的候选列表（原有候选仍在最前，保持旧行为优先级）。
2. `crates/goose/src/agents/state_machine/ops_toolcalling.rs`：`ToolDisposition::ParseError` 回给模型的
   错误文案从 `Correct the arguments and try again.` 改为明确要求“只回一个严格 JSON 对象（不要
   markdown 围栏、注释、尾逗号）；不需要工具就用纯文本回答”。
3. 新增 3 个单测：尾逗号修复（含数组）、不误伤字符串内逗号、弯引号归一化。

## 行为变化

- 模型产出的非法 JSON（尾逗号、弯引号、整串被外层引号包裹）现在能被接受，工具调用不再直接失败。
- 弯引号归一化会**改写字符串内容**：合法 JSON 字符串里本来出现的 `“` 也会被换成 `"`；仅当首次严格
  解析失败时才会走到这条路径，因此合法输入不受影响，但“解析失败后又恰好含弯引号”的输入其字符串
  内容会被改写（见“风险”）。
- 解析失败时给模型的提示语变长、更具体，属于提示工程变更。

## 触及文件

| 文件 | 性质 |
|---|---|
| `crates/oi-kit-provider-types/src/json.rs` | 修复链扩展 + 3 个单测 |
| `crates/goose/src/agents/state_machine/ops_toolcalling.rs` | 错误文案一行 |

两个文件都是上游既有文件，未新增模块、未改公开 API 签名（`normalize_smart_quotes`、
`strip_outer_quotes`、`repair_trailing_commas` 均为私有函数）。

## 测试证据

环境：本地已装 `rust-toolchain.toml` 指定的 1.99.0（`cargo 1.99.0 (5f94df478 2026-08-27)`、
`rustc 1.99.0 (b940084d7 2026-09-28)`），`--offline`，`CARGO_TARGET_DIR` 指向工作区外的
`.build/goose-target`。受影响的 crate 不依赖 NASM，无需额外环境变量。

1. 新增/相关单测（`json` 模块共 20 个）：

```text
$ cargo test -p oi-kit-provider-types --offline --lib json::
running 20 tests
test json::tests::test_parse_tool_arguments_repairs_trailing_commas ... ok
test json::tests::test_parse_tool_arguments_preserves_commas_inside_strings ... ok
test json::tests::test_parse_tool_arguments_normalizes_smart_quotes ... ok
...（其余 17 个既有 json 测试均 ok）
test result: ok. 20 passed; 0 failed; 0 ignored; 0 measured; 693 filtered out; finished in 0.00s
```

2. 受影响 crate 全量：

```text
$ cargo test -p oi-kit-provider-types --offline --lib        # 打补丁后
test result: FAILED. 705 passed; 8 failed; 0 ignored; 0 measured; 0 filtered out; finished in 1.13s

$ cargo test -p oi-kit-provider-types --offline --lib        # 同一提交、git checkout -- . 还原后
test result: FAILED. 702 passed; 8 failed; 0 ignored; 0 measured; 0 filtered out; finished in 1.43s
```

差值即补丁新增的 3 个测试（702 → 705）；失败的 8 个在打补丁前后**完全相同**，是固定提交在
Windows 上的既有失败，与 JSON 解析无关：

```text
formats::databricks::tests::test_format_messages_with_image_path
formats::openai::tests::test_create_request_threads_supports_vision
formats::openai::tests::test_format_messages_with_image_path
images::tests::test_detect_image_path
images::tests::test_detect_image_path_prefers_existing_literal_backslash_path
images::tests::test_detect_image_path_with_shell_escaped_metacharacters
images::tests::test_detect_image_path_with_spaces
images::tests::test_detect_image_path_with_unicode_separators
```

（这 8 个正是台账 0043 `0043-windows-image-path-detection.patch` 要修的 Windows 路径识别缺陷——
同一 crate，可以顺带一起提。）

3. 第二个受影响文件位于 `goose` crate（只改一行错误文案），用编译检查 + 全量 lib 测试证明：

```text
$ cargo check -p goose --offline
    Checking goose v1.62.0 (...\.build\upstream-goose\crates\goose)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 1m 20s

$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib          # 打补丁后
test result: FAILED. 2130 passed; 38 failed; 0 ignored; 0 measured; 0 filtered out; finished in 38.52s

$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib          # 干净基线（同一提交）
test result: FAILED. 2130 passed; 38 failed; 0 ignored; 0 measured; 0 filtered out; finished in 50.04s
```

两次失败名单 `diff` 为空，失败集合完全相同；`goose` 侧没有新增测试，所以通过数持平。
断言解析失败信息的既有用例（`state_machine::tests::tool_lifecycle`、
`state_machine::tests::provider_lifecycle` 共 31 个）全部 `ok`——它们只断言子串
`could not be parsed`（`tests/tool_lifecycle.rs:395`、`:398`，`tests/provider_lifecycle.rs:115`、
`:118`），补丁保留了该子串。

（`goose` 测试目标需要原生 NASM，用 `AWS_LC_SYS_PREBUILT_NASM=1` 走 aws-lc-sys 自带的预编译对象，
详见 0001 说明；`oi-kit-provider-types` 无此依赖，不需要该变量。）

## Zoder 专属依赖

无。全文检索 `ZODER_`/`broker`/`worktree`/`trust`/`builtins/`/`tauri`/`localhost:`/`X-Secret-Key`/
`SECRET_ENV` 命中 0 次；两个文件都是上游既有文件，未依赖任何前置 Zoder 补丁（在纯净的
`v1.62.0` 检出上可直接应用并测试）。

## 已发布的上游 issue（2026-12-25）

- issue：[#14542 safely_parse_json: recover from trailing commas, smart quotes and outer quoting in tool arguments](https://github.com/aaif-goose/goose/issues/14542)
- 发布文本按 goose 的 feature request 模板从下方草案改写（问题/期望结果/可能方案/额外上下文），不含代码级实现细节；草案原文保留于下。

### 原草案（发布前，PR 描述体）

> **Title:** `safely_parse_json`: recover from trailing commas, smart quotes and outer quoting in tool arguments
>
> When a model emits tool arguments like `{"a": 1,}` or wraps the object in Chinese/typographic quotes
> (`“{"a": 1}”`), `safely_parse_json` fails even though the intent is unambiguous, and the tool call is
> dropped. This PR extends the existing recovery chain (truncation repair, control-char escaping) with
> three normalizations applied **only after strict parse fails**: trailing-comma removal (string-aware,
> escape-aware), smart-quote normalization, and stripping one outer pair of quotes. It also makes the
> `ParseError` tool result ask for a single strict JSON object instead of a generic retry.
> Three unit tests cover trailing commas (object/array), commas inside strings, and smart quotes.

## 风险

- **文案在上游有两份**：同一句 `The tool call could not be parsed: ... Correct the arguments and try
  again.` 还存在于 `crates/oi-kit-agent/src/unhandled_tool_calls.rs:47`，并在
  `crates/oi-kit-agent/tests/unhandled_tool_calls.rs:106` 被**逐字断言**
  （`explains_calls_that_could_not_be_parsed`）。本补丁只改 `goose` 那份，两处会不一致；上游评审
  很可能要求同时改 `oi-kit-agent` 并更新该测试。回推前建议把这条一起改掉。
- **弯引号归一化改写内容**：只在严格解析失败后生效，但会把字符串字面量里的 `“ ” ‘ ’` 全部替换，
  上游可能要求只作用于结构性字符（例如仅当引号在字符串外时才替换）。若被要求，需改为状态机式
  替换（本补丁的 `repair_trailing_commas` 已有类似的 in-string 扫描，可复用）。
- **错误文案属提示工程**：上游可能重写措辞，评审时不必坚持原文。
- `strip_outer_quotes` 对 `"{\"a\":1}"` 这类“整体被引号包裹且内部转义”的串只剥一层，剥完仍是
  带转义的 JSON 字符串；返回的是 `Value::String` 而不是对象时，`parse_tool_arguments` 的调用方
  仍会按非对象处理（既有 `test_parse_tool_arguments_non_object_json_unchanged` 已覆盖该语义）。
- 时间/复杂度：纯字符串处理，无新依赖；`repair_trailing_commas` 是 O(n) 单遍扫描（仅在解析失败
  路径执行）。
