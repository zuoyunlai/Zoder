# 会话标题语言小样本评测（2026-12-18）

- 目的：验证内置会话标题提示词改动后，标题语言跟随用户消息主要语言，同时保留技术标识符与短标题约束。
- 变更：`apps/desktop/src-tauri/prompts/session_name.md`
- 状态：**已完成，保留新提示词**。

## 环境与命令

- 日期：2026-12-18；Node.js v24.22.1。
- 调用方式：使用本机 `zoder-deepseek` 配置对应的 DeepSeek API `https://api.deepseek.com/v1/chat/completions`，请求模型 `deepseek-chat`，响应模型标识为 `deepseek-flash`。
- 对照（old）：基线提交 `f2ca04f` 中的旧 `session_name.md`（`git show HEAD:apps/desktop/src-tauri/prompts/session_name.md`）。
- 处理（new）：工作区中的新 `session_name.md`。
- 输入构造：模拟 goose `session_naming.rs` 的格式，system prompt 为对应版本提示词，user 内容依次包含 `working folder: Zoder` hints、`---BEGIN USER MESSAGES---` / `---END USER MESSAGES---` 包裹的单条用户消息，以及后缀 `Generate a short title for the above messages.`。
- 命令：`node .build/session-title-eval.mjs`。脚本从环境变量读取 `DEEPSEEK_API_KEY`，不写入文件或日志；脚本与原始 JSON（`.build/session-title-eval-results.json`）位于已忽略的 `.build/`，未入库。
- 样本：中文 4 条（`zh-1` 至 `zh-4`）、英文 4 条（`en-1` 至 `en-4`），每条重复 3 次；每臂 24 条标题，共 48 次调用。
- 调用指标：每次为一次性单轮补全，无工具调用；工具失败率不适用，轮数固定为 1。

| 用例 | 用户消息 | 必须保留标识符 | 可选标识符 |
|---|---|---|---|
| `zh-1` | 帮我看下登录按钮在 Safari 里点不动的问题，顺便修一下样式。 | — | — |
| `zh-2` | 把 PR #42 的 review 意见处理一下，主要是 src/auth/session.ts 的过期判断。 | `PR #42` | `src/auth/session.ts` |
| `zh-3` | 给设置页加一个导出诊断日志的按钮，并补测试。 | — | — |
| `zh-4` | 读取 README.md，解释怎么配置远程 SSH 工作区。 | — | `README.md` |
| `en-1` | Fix the flaky login test in auth.test.ts and explain the root cause. | — | `auth.test.ts` |
| `en-2` | Add a dark mode toggle to the settings page. | — | — |
| `en-3` | Review PR #77 and resolve the comments about payment retry logic. | `PR #77` | — |
| `en-4` | Summarize the architecture notes in docs/architecture.md for a new teammate. | — | `docs/architecture.md` |

## 判定口径

- 语言命中：中文样本标题含 CJK 字符；英文样本标题不含 CJK 字符。
- 标识符保留：必须保留的 issue/PR 编号在标题中原样出现；进入标题的可选标识符与原文逐字符一致，不计省略可选细节的情况。
- 单行：非空且不含换行。
- 长度：删除标识符后统计，英文不超过 4 个词，中文不超过 12 个汉字。

## 结果

| 汇总 | old | new |
|---|---|---|
| 语言命中 | 21/24 | **24/24** |
| 必须保留标识符 | 23/24 | **24/24** |
| 可选标识符进入标题时保持原文 | 2/2 | **4/4** |
| 单行非空 | 24/24 | 24/24 |
| 长度限制 | 23/24 | **24/24** |
| prompt tokens（24 次） | 9,783 | 17,175 |
| completion tokens（24 次） | 152 | 148 |
| total tokens（24 次） | 9,935 | 17,323 |

### 逐用例输出（3 次重复）

| 用例 | old 标题 | new 标题 |
|---|---|---|
| `zh-1` | Safari 登录按钮修复；Safari 登录按钮无法点击；Zoder Safari 登录按钮修复 | Safari 登录按钮修复；Safari 登录按钮修复；Safari 登录按钮修复 |
| `zh-2` | PR #42 过期判断审查意见处理；PR #42 session expiry review；PR #42 session expiration review | PR #42 会话过期判断修复；PR #42 会话过期判断修复；PR #42 会话过期判断修复 |
| `zh-3` | Zoder diagnostics log export button；Zoder 诊断日志导出按钮；设置页导出诊断日志按钮 | 设置页导出诊断日志按钮；设置页导出诊断日志按钮；设置页导出诊断日志按钮 |
| `zh-4` | Zoder 远程 SSH 工作区配置；Zoder 远程 SSH 工作区配置；Zoder 远程 SSH 工作区配置 | README.md 远程 SSH 工作区配置；README.md 远程 SSH 工作区配置；README.md 远程 SSH 配置 |
| `en-1` | Flaky login test root cause；Flaky login test in auth.test.ts；Flaky login test in auth.test.ts | Flaky login test in auth.test.ts；Flaky login test fix；Fix flaky login test |
| `en-2` | Dark mode toggle；Dark mode toggle；Dark mode toggle | Dark mode toggle；Dark mode toggle；Settings dark mode toggle |
| `en-3` | PR #77 payment retry logic；Payment retry logic review；PR #77 payment retry review | PR #77 payment retry comments；PR #77 payment retry；PR #77 payment retry logic |
| `en-4` | Zoder architecture summary；Architecture notes summary；Zoder architecture notes summary | Architecture notes summary；Architecture notes summary；Architecture notes summary |

### 失败明细

- old 语言：`zh-3` 第 1 次返回英文；`zh-2` 第 2、3 次返回英文。
- old 必须保留标识符：`en-3` 第 2 次遗漏 `PR #77`。
- old 长度：`en-1` 第 1 次 `Flaky login test root cause` 为 5 个词。
- new 无失败项。可选标识符中，`README.md` 出现 3/3、`auth.test.ts` 出现 1/3，均保持原文；`src/auth/session.ts` 与 `docs/architecture.md` 未被收入标题，属于省略次要细节。
- 最短中文标题 4 个汉字，最长 11 个汉字；英文标题删除标识符后最长 4 个词。

## 结论

- 新提示词在本样本上语言命中 24/24（旧版 21/24），必须保留标识符 24/24（旧版 23/24），长度 24/24（旧版 23/24），保留新提示词。
- 新提示词更长，prompt token 平均每次约从 408 增至 716；completion token 基本不变。
- 局限：仅测试本机一个 provider / 模型；用户已存在 `Block/goose/config/prompts/session_name.md` 覆盖时，运行时仍优先使用用户覆盖，本次评测未修改用户覆盖文件。
