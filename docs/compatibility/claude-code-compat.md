# Claude Code 兼容性清单

- 日期：2026-12-09
- 用途：M3/M4 兼容层的输入。记录 Claude Code 的公开格式、字段、事件和边界，以及我们打算支持到哪一层。
- 来源：官方文档（hooks、skills、plugins overview/manifest/components、mcp、sub-agents、tools reference）和公开仓库 `anthropics/claude-code` 的插件示例、marketplace 配置、示例命令。
- 边界：仓库不包含 Claude Code 的实现源码，`LICENSE.md` 为 Anthropic 保留所有权利、受商业条款约束。本清单只用于格式兼容，不复制其代码。

> 阅读范围说明：文档较大，hooks、skills、mcp、sub-agents、tools reference 只抽取了与格式相关的章节，没有逐页读完；未读到的细节在文末“待核实”里列出。

## 1. 目录与文件约定

| 内容 | 路径 |
|------|------|
| 项目技能 | `.claude/skills/<name>/SKILL.md` |
| 个人技能 | `~/.claude/skills/<name>/SKILL.md` |
| 项目命令（旧格式） | `.claude/commands/<name>.md`，子目录用 `:` 分段 |
| 项目子代理 | `.claude/agents/<name>.md` |
| 项目设置 | `.claude/settings.json` |
| 本地设置 | `.claude/settings.local.json` |
| 用户设置 | `~/.claude/settings.json` |
| 项目 MCP | `.mcp.json`（项目根） |
| 本地/用户 MCP | `~/.claude.json` |
| 插件清单 | `<plugin>/.claude-plugin/plugin.json` |
| 插件市场 | `<marketplace>/.claude-plugin/marketplace.json` |
| 插件组件 | `skills/`、`commands/`、`agents/`、`hooks/hooks.json`、`.mcp.json`、`.lsp.json`、`output-styles/`、`workflows/`、`themes/`、`monitors/`、`bin/` |

## 2. 技能 `SKILL.md`

### 2.1 Frontmatter 字段

字段名用小写加连字符，只有 `when_to_use` 是下划线。所有字段可选，只有 `description` 建议填写。无法识别的字段会被忽略，不报错；开头的 `---` 必须是文件第一行，否则整个文件按正文处理；YAML 解析失败时技能仍加载，但字段全为空。

| 字段 | 作用 |
|------|------|
| `name` | `/` 菜单里的命令名，默认取目录名；插件技能里是命令的最后一段 |
| `description` | 技能做什么、何时使用；Claude 用它决定是否加载，建议把主要用例放前面 |
| `when_to_use` | 补充触发场景，追加在 description 后，和 description 合计在技能列表里截断到 1536 字符 |
| `argument-hint` | 自动补全时的参数提示，如 `[issue-number]` |
| `arguments` | 命名位置参数，供 `$name` 替换；空格分隔或 YAML 列表 |
| `disable-model-invocation` | `true` 时 Claude 不会自动加载，只能由用户输入 `/name` |
| `user-invocable` | `false` 时只允许 Claude 调用，不出现在 `/` 菜单 |
| `allowed-tools` | 调用该技能的回合内免审批的工具，空格或逗号分隔，或 YAML 列表；下一条消息后失效 |
| `disallowed-tools` | 技能激活期间从工具池移除的工具 |
| `model` | 用户用 `/name` 调用该技能时的模型，或 `inherit` |
| `effort` | 本回合的努力等级：`low`、`medium`、`high`、`xhigh`、`max` |
| `context` | 设为 `fork` 时在派生子代理上下文中运行 |
| `agent` | `context: fork` 时使用的子代理类型 |
| `background` | 仅 `context: fork` 有效，`false` 表示等待结果 |
| `hooks` | 按事件名索引的 YAML map，如 `PreToolUse` |
| `paths` | 激活该技能的文件 glob，逗号分隔或 YAML 列表 |
| `shell` | `!` 注入命令使用的 shell：`bash` 或 `powershell` |
| `metadata` | 自定义键值 map，Claude Code 不读取 |
| `license` / `compatibility` | Agent Skills 规范字段，Claude Code 接受但不处理 |

### 2.2 命令名解析

- 普通技能目录：frontmatter `name` 或目录名，如 `.claude/skills/deploy-staging/SKILL.md` → `/deploy-staging`。
- 嵌套目录且重名时用路径前缀，如 `/apps/web:deploy`。
- `.claude/commands/deploy.md` → `/deploy`；子目录 `frontend/component.md` → `/frontend:component`。
- 插件技能：`/<plugin>:<name>`，如 `my-plugin/skills/review/SKILL.md` → `/my-plugin:review`。
- 技能名不能包含零宽字符、控制字符、私有区字符、双向控制字符、连续或首尾空格、`<`、`>`。

### 2.3 正文替换

| 变量 | 含义 |
|------|------|
| `$ARGUMENTS` | 调用时传入的全部参数；没有占位符接收时，以 `ARGUMENTS: <value>` 追加 |
| `$ARGUMENTS[N]` | 按 0 起索引取单个参数 |
| `$N` | `$ARGUMENTS[N]` 的简写，`$0` 是第一个参数 |
| `$name` | `arguments` 中声明的命名参数 |
| `${CLAUDE_SESSION_ID}` | 当前会话 ID |
| `${CLAUDE_EFFORT}` | 当前努力等级 |
| `${CLAUDE_SKILL_DIR}` | 技能 `SKILL.md` 所在目录 |
| `${CLAUDE_PROJECT_DIR}` | 项目根目录 |
| `${CLAUDE_PLUGIN_ROOT}` | 插件安装目录，仅插件技能 |
| `${CLAUDE_PLUGIN_DATA}` | 插件持久数据目录，仅插件技能 |

正文还支持 `!`command`` 形式的动态上下文注入（运行 shell 并把输出内联）和 `@file` 文件引用。支持附件文件放在技能目录内。参数用 shell 风格引号解析，`$0` 在 `/my-skill "hello world" second` 中展开为 `hello world`。

## 3. 斜杠命令

`.claude/commands/*.md` 是旧格式，已经并入技能体系。它接受与技能相同的 frontmatter，但 `name` 和 `paths` 不适用。文件成为命令，子目录用 `:` 分段。正文同样支持 `$ARGUMENTS`、`$N`、`!` 注入和 `@` 引用。示例 `.claude/commands/commit-push-pr.md` 使用：

```yaml
---
allowed-tools: Bash(git checkout --branch:*), Bash(git add:*), Bash(git status:*), Bash(git push:*), Bash(git commit:*), Bash(gh pr create:*)
description: Commit, push, and open a PR
---
```

## 4. 子代理

`.claude/agents/<name>.md` 或插件 `agents/`。命名 `<plugin>:<name>`，子目录加入命名段。支持的主要 frontmatter：

| 字段 | 作用 |
|------|------|
| `name` | 唯一标识，最长 256 字符，不能含 `:` |
| `description` | 何时把任务委派给它 |
| `tools` | 可用工具，逗号分隔或 YAML 列表；省略时继承 |
| `disallowedTools` | 从可用池移除的工具 |
| `model` | `sonnet`、`opus`、`haiku`、`fable`、完整模型 ID 或 `inherit` |
| `permissionMode` | `default`、`acceptEdits`、`auto`、`dontAsk`、`bypassPermissions`、`plan`、`manual`；插件子代理忽略 |
| `maxTurns` | 最大回合数 |
| `autoCompactWindow` | 子代理自动压缩窗口，最小 100000 |
| `skills` | 启动时预加载进上下文的技能 |
| `mcpServers` | 额外 MCP 服务器；插件子代理忽略 |
| `hooks` | 子代理范围内的 hooks；插件子代理忽略 |
| `memory` | `user`、`project`、`local` |
| `background` | `true` 时保持在后台 |
| `effort` | 努力等级 |
| `isolation` | `worktree` 时在临时 git worktree 中运行 |
| `color` | `red`、`blue`、`green`、`yellow`、`purple`、`orange`、`pink`、`cyan` |
| `initialPrompt` | 作为主会话代理时的首条用户消息；插件子代理忽略 |

## 5. Hooks

### 5.1 配置结构

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "if": "Bash(rm *)",
            "command": "${CLAUDE_PROJECT_DIR}/.claude/hooks/block-rm.sh",
            "args": []
          }
        ]
      }
    ]
  }
}
```

三层结构：事件 → matcher 组 → handler 数组。位置包括用户设置、项目设置、本地设置、托管策略、插件 `hooks/hooks.json`、技能 frontmatter、子代理 frontmatter。

### 5.2 Matcher

- `"*"`、空字符串或省略：匹配所有。
- 只含字母、数字、`_`、`-`、空格、逗号、`|`：精确匹配，逗号或 `|` 分隔多个值。
- 含其他字符：按 JavaScript 正则、非锚定匹配。
- 工具事件的 matcher 匹配 `tool_name`；MCP 工具名形如 `mcp__<server>__<tool>`，插件 MCP 工具形如 `mcp__plugin_<plugin>_<server>__<tool>`。
- 部分事件有专用 matcher：`SessionStart` 匹配启动方式，`PreCompact` 匹配触发原因，`FileChanged` 匹配文件名等。

### 5.3 Handler 类型与字段

类型：`command`、`http`、`mcp_tool`、`prompt`、`agent`。

通用字段：`type`（必填）、`if`（一条权限规则，仅工具类事件和 `PreSkillShellCommand` 有效）、`timeout`（command/http/mcp_tool 默认 600 秒，prompt 30，agent 60；部分事件降到 30 或 10；SessionEnd 共享 1.5 秒预算）、`statusMessage`、`once`（仅技能 frontmatter 有效）。

`command` 特有：`command`、`args`（有 args 时走 exec 形式，无 shell；无 args 时走 shell 形式）、`async`、`asyncRewake`、`shell`（`bash` 或 `powershell`）、`onFailure`（`continue` 或 `block`）。

`http`：向 URL POST 事件 JSON，响应体按同一套 JSON 输出格式解析。
`mcp_tool`：调用已配置 MCP 服务器上的工具。
`prompt` / `agent`：把判断交给模型或子代理；属于实验能力。

### 5.4 输入与输出

通用输入字段：`session_id`、`prompt_id`、`transcript_path`、`cwd`、`scratchpad_dir`；工具事件另有 `tool_name`、`tool_input` 等字段；子代理相关事件带 `agent_id`、`agent_type`。

退出码：`0` 成功，stdout 进入转录；缺少 JSON 决定或 JSON 解析失败都按成功处理，不阻断执行。`2` 阻断，stderr 交给 Claude；其他非零为不阻断错误，stderr 给用户。

普通 stdout 注入模型上下文的事件：`SessionStart`、`UserPromptSubmit`、`UserPromptExpansion`、`PostModelSwitch`；`PreToolUse`、`Stop` 等只进入转录或调试日志。

JSON 输出（退出 0 时写 stdout）：

| 字段 | 含义 |
|------|------|
| `continue` | 默认 `true`；`false` 时停止处理，但不阻断 PreToolUse，需要配合 `permissionDecision: "deny"` |
| `stopReason` | `continue: false` 时展示给用户 |
| `suppressOutput` | 目前无效果 |
| `systemMessage` | 给用户的警告 |
| `terminalSequence` | 允许列表内的 OSC 序列，用于桌面通知、窗口标题、响铃 |
| `decision` / `reason` | 部分事件的顶层阻断字段 |
| `hookSpecificOutput` | 富控制对象，必须带 `hookEventName` |
| `hookSpecificOutput.additionalContext` | 注入模型上下文，作为 system reminder |
| `PreToolUse.hookSpecificOutput.permissionDecision` | `allow`、`deny`、`ask`、`defer` |
| `PermissionRequest.hookSpecificOutput.decision.behavior` | `allow` 或 `deny` |
| `MessageDisplay.hookSpecificOutput.displayContent` | 只替换屏幕显示，不改转录和模型输入 |

`additionalContext`、`systemMessage`、`initialUserMessage` 和普通 stdout 各有 10000 字符上限，超出会落文件并给路径加 2000 字符预览。

### 5.5 事件清单

`SessionStart`、`Setup`、`UserPromptSubmit`、`UserPromptExpansion`、`PreSkillShellCommand`、`PreToolUse`、`PermissionRequest`、`PermissionDenied`、`PostToolUse`、`PostToolUseFailure`、`PostToolBatch`、`Notification`、`MessageDisplay`、`SubagentStart`、`SubagentStop`、`TaskCreated`、`TaskCompleted`、`Stop`、`StopFailure`、`TeammateIdle`、`InstructionsLoaded`、`ConfigChange`、`CwdChanged`、`DirectoryAdded`、`FileChanged`、`WorktreeCreate`、`WorktreeRemove`、`PreCompact`、`PostCompact`、`PreModelSwitch`、`PostModelSwitch`、`Elicitation`、`ElicitationResult`、`SessionEnd`。

我们首期只实现：`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`PostToolUseFailure`、`Stop`、`Notification`、`PreCompact`、`SubagentStart`、`SubagentStop`、`SessionEnd`。其余事件先解析、记录、不触发。

## 6. 插件

### 6.1 清单 `plugin.json`

只有 `name` 必填，kebab-case，每个组件以它为命名空间。常用字段：

| 字段 | 类型 | 说明 |
|------|------|------|
| `name` | 字符串 | 插件标识，必填 |
| `displayName` | 字符串 | 界面显示名 |
| `version` | 字符串 | 版本；设置了就固定到该版本 |
| `description` | 字符串 | 简介 |
| `author` | 对象 | `name` 必填，可选 `email`、`url` |
| `homepage` / `repository` / `license` / `keywords` | — | 元数据 |
| `defaultEnabled` | 布尔 | 默认是否启用，默认 `true` |
| `engines` | 对象 | `{ "claude-code": ">=2.1.400" }` 形式的版本范围 |
| `dependencies` | 数组 | 依赖的插件名、`name@marketplace` 或对象 |
| `userConfig` | 对象 | 启用时向用户询问的配置项 |
| `skills` | 路径或数组 | 追加到默认 `skills/` 扫描 |
| `commands` | 路径、数组或对象 | 替换默认 `commands/` 扫描 |
| `agents` | 路径或数组 | 替换默认 `agents/` 扫描 |
| `hooks` | 路径、对象或数组 | 与 `hooks/hooks.json` 合并 |
| `mcpServers` | 路径、对象或数组 | 与 `.mcp.json` 合并 |
| `lspServers` | 路径、对象或数组 | LSP 配置 |
| `outputStyles` / `workflows` / `experimental.themes` | 路径 | 其他组件 |
| `experimental.monitors` | 路径或数组 | 后台监视器 |
| `channels` | 数组 | 绑定到 MCP 服务器的消息通道 |

路径必须相对插件根、以 `./` 开头、解析后仍在插件根内且存在。

### 6.2 默认布局

```text
plugin-name/
├── .claude-plugin/plugin.json
├── skills/<name>/SKILL.md
├── commands/<name>.md
├── agents/<name>.md
├── hooks/hooks.json
├── .mcp.json
├── .lsp.json
├── output-styles/<name>.md
├── themes/<slug>.json
├── workflows/<name>.js
├── monitors/monitors.json
├── bin/
└── scripts/
```

`commands`、`agents`、`outputStyles`、`workflows`、`themes`、`monitors` 的设置会替换默认目录；`skills` 是追加；`hooks`、`mcpServers`、`lspServers` 是合并。

### 6.3 市场 `marketplace.json`

```json
{
  "$schema": "https://json.schemastore.org/claude-code-marketplace.json",
  "name": "claude-code-plugins",
  "version": "1.0.0",
  "description": "…",
  "owner": { "name": "Anthropic", "email": "support@anthropic.com" },
  "plugins": [
    {
      "name": "commit-commands",
      "description": "…",
      "author": { "name": "Anthropic" },
      "source": {
        "source": "git-subdir",
        "url": "https://github.com/anthropics/claude-plugins-official.git",
        "path": "plugins/commit-commands",
        "ref": "main"
      },
      "category": "productivity"
    }
  ],
  "renames": { "ralph-wiggum": "ralph-loop" }
}
```

安装作用域：用户、项目、本地；磁盘位置 `~/.claude/plugins/`。插件名和组件名会加命名空间：技能 `/plugin:skill`，代理 `plugin:agent`，MCP 服务器 `plugin:plugin:server`，工具 `mcp__plugin_<plugin>_<server>__<tool>`。

### 6.4 用户配置与环境变量

`userConfig` 的每项是严格对象：`type`（`string`、`number`、`boolean`、`directory`、`file`）、`title`、`description` 必填；可选 `required`、`default`、`options`、`multiple`、`sensitive`、`min`、`max`。非敏感值存 `pluginConfigs`，敏感值进系统安全存储。

引用方式：`${user_config.KEY}`（MCP/LSP 配置、exec 形式 hook 的 args、技能与代理正文）和 `CLAUDE_PLUGIN_OPTION_<KEY>`（hook 进程环境）。shell 形式 hook、monitor、MCP `headersHelper` 拒绝 `${user_config.*}`。

路径变量：`${CLAUDE_PLUGIN_ROOT}`、`${CLAUDE_PLUGIN_DATA}`、`${CLAUDE_PROJECT_DIR}`。

## 7. MCP

### 7.1 作用域

| 作用域 | 加载范围 | 是否共享 | 存储位置 |
|--------|----------|----------|----------|
| local | 当前项目 | 否 | `~/.claude.json` |
| project | 当前项目 | 是 | 项目根 `.mcp.json` |
| user | 所有项目 | 否 | `~/.claude.json` |

项目级 `.mcp.json` 在交互会话里需要用户批准。

### 7.2 配置形状

```json
{
  "mcpServers": {
    "local-tool": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "some-mcp-server"],
      "env": { "API_KEY": "${API_KEY}" }
    },
    "remote-tool": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${TOKEN}" }
    }
  }
}
```

规则：
- `stdio` 用 `command`、`args`、`env`。
- `http` 用 `url`、`headers`；`sse` 已弃用但仍兼容；`ws` 用于 WebSocket。
- 有 `url` 但没有 `type` 是配置错误，因为无 `type` 会被当成 stdio。
- 支持 `${VAR}` 和 `${VAR:-default}` 展开；stdio 服务器环境里有 `CLAUDE_PROJECT_DIR`。
- 插件 MCP 服务器在 `/mcp` 里显示为 `plugin:<plugin>:<server>`，工具名加 `mcp__plugin_` 前缀。

## 8. 工具名映射

首版映射表（Claude Code → RustCode）：

| Claude Code | RustCode | 阶段 |
|-------------|----------|------|
| `Read` | `read_file` | M1 |
| `Write` | `write_file` | M1 |
| `Edit` / `MultiEdit` | `edit_file` | M1 |
| `Bash` / `PowerShell` | `run_command` | M1 |
| `BashOutput` | `process_output` | M1 |
| `KillShell` | `process_kill` | M1 |
| `Glob` | `glob` | M1 |
| `Grep` | `grep` | M1 |
| `LS` | `list_dir` | M1 |
| `Skill` | `use_skill` | M3 |
| `Task` | `subagent` | M4 |
| `WebFetch` | `fetch_url` | 后续 |
| `WebSearch` | `web_search` | 后续 |
| `TodoWrite` | `todo_write` | 后续 |
| `NotebookEdit` | `notebook_edit` | 后续 |
| `AskUserQuestion` | `ask_user` | 后续 |
| `EnterPlanMode` / `ExitPlanMode` | `plan_mode` | 后续 |
| `Monitor` | `monitor` | 后续 |

完整工具清单以 tools reference 为准；实现时从文档生成，不手写死表。

## 9. 明确不支持或降级

- Claude 托管能力：claude.ai 技能同步、Anthropic 官方市场认证、远程插件授权、托管策略拉取。插件安装只支持本地目录、压缩包和公开 git 源。
- Mods（在 Claude Code 进程内运行的 JavaScript hooks、可绘制界面）：不执行；遇到时提示不支持。
- Channels、LSP 服务器、monitors、workflows、output styles、themes、`bin/` PATH 注入：首版解析但不执行，界面标注“已导入，未启用”。
- `model`、`effort`、`context: fork`、`agent`：映射到我们自己的模型配置和子代理；无法映射时忽略并警告。
- `terminalSequence`、`MessageDisplay`：不实现显示层效果。
- Hooks 不能绕过权限引擎；所有命令执行、文件写入仍走我们的审批流程。
- 版本门槛字段和实验字段：忽略并记录警告，不静默失败。
- Claude Code 的具体提示词、工具编排和压缩策略：不复刻，按国产模型重新设计。

## 10. 实现建议

兼容层拆成这些模块，对应设计文档的 `crates/compat`：

- `skills`：扫描目录、解析 frontmatter、生成技能清单、替换参数和路径变量、执行 `!` 注入（走权限）。
- `commands`：按技能处理，命令名取自文件名或 frontmatter。
- `agents`：解析 frontmatter，映射到子代理配置；忽略插件子代理不支持的字段。
- `hooks`：解析配置、匹配事件和 matcher、执行 command/http、解析退出码和 JSON 输出；首期只接 11 个事件。
- `plugins`：解析 `plugin.json` 和 marketplace、安装/启用/禁用、路径包含校验、组件合并规则。
- `mcp_config`：解析 `.mcp.json` 和插件 MCP 配置，做 `${VAR}` 展开；M5 再接客户端。
- `tool_map`：维护 Claude 工具名到本项目工具的映射，未命中时显式报错。

测试夹具可以直接用公开仓库里的文件：

- `.claude/commands/commit-push-pr.md`：命令 frontmatter 和 `!` 注入。
- `.claude-plugin/marketplace.json`：市场条目和 `git-subdir` 源。
- `plugins/README.md`：标准插件布局。
- `examples/hooks/bash_command_validator_example.py`：PreToolUse hook 的 stdin/exit 2 约定。

## 11. 待核实

以下内容本次没有读全，实施前需要补：

- tools reference 的完整工具表和各工具的权限要求（文件过大，只确认了名称口径）。
- 每个 hook 事件的完整输入 schema 和 decision control 细节（只读了通用字段和事件清单）。
- `settings.json` 的权限规则语法、`permissions` 字段和托管设置合并规则。
- 插件加载顺序、版本固定、安装/更新/卸载的完整语义（`plugins/loading.md`、`plugins/install.md`）。
- 子代理的 `permissionMode`、`memory`、`isolation` 在非 Claude 运行时下的具体行为。
- hooks 输出的完整语义（退出 0 的普通 stdout 注入事件、无决定时的放行行为）：2026-12-09 通过官方文档镜像和搜索摘要交叉核对；当时官方站点网络不可达，未直接读取原文。
- Agent SDK 与 headless 模式的事件差异。
