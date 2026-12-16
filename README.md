# Zoder

Zoder 是一个通过 ACP 连接智能体后端的桌面智能体：默认启动内置 goose 后端，也可在开启特性开关后接入外部 ACP 后端（本机进程、WebSocket 服务或 SSH 远程工作区）。当前提供（M0 + M1 + M2）：

目前仅支持 Windows（x64）；其他平台没有完整的密钥存储、单实例与文件监听实现。

- Tauri 2 桌面壳，启动并托管内置智能体后端进程
- 自研 React 界面，通过 ACP WebSocket 流式聊天
- 会话列表与 `session/load` 恢复，支持重命名、置顶、删除与导出 Markdown，搜索可匹配标题与聊天内容
- 会话行显示最新时间，悬停显示路径/消息数摘要与操作图标，`···` 菜单集中管理会话
- 工具调用卡片、权限审批（含工具参数）、模式与模型切换
- 输入框可附加图片与文本文件（选择、粘贴截图或拖入），随提示以 ACP 图片/内嵌资源块发送，并在用户消息中预览
- 生成过程中仍可输入：Enter 把消息排队到本轮结束后发送，点「插话」把内容插入当前运行；后端不支持 steer 时自动转为排队
- 工具输出会把敏感环境变量值（`API_KEY` / `*_KEY` / `TOKEN` / `SECRET` / `PASSWORD`）替换为 `[redacted]`，避免密钥进入会话记录
- 工具卡显示结构化结果标签（已拒绝 / 策略拒绝 / 参数解析失败 / 工具不可用 / 未执行 / 执行失败），来自 sidecar 的 `_meta.goose.outcome`
- 发布版启用 CSP；sidecar 就绪探测使用带 `X-Secret-Key` 的 `/ready`；shell 与 MCP stdio 子进程启动前移除注入的密钥环境变量；`ZODER_GOOSE_BIN` 仅在调试构建生效
- 未发送的输入与排队中的消息按会话保存在本机，切换会话或重启应用后恢复
- 后台会话的审批请求不再自动取消：顶栏通知中心汇总等待审批、已完成与出错的会话，点击可直接切换并处理
- 工作区选择、懒加载项目树（遵循 `.gitignore` / `.ignore`）、文件搜索、文件预览与编辑；图片文件（PNG/JPEG/GIF/WebP/BMP/SVG/ICO/AVIF）可直接预览（大图自动缩放到 2048px 并缓存），打开文件时会预加载同目录相邻的文本/图片，Markdown 大纲可把单节添加到上下文，`@文件#标题` 也可直接引用单节，PDF 在面板内查看，音频/视频可直接播放，HTML 在沙箱 iframe 中预览（可加载同目录资源），文件树支持新建文件/文件夹、重命名与删除（删除前确认）
- 助手回复按 Markdown 渲染，代码块一键复制
- 亮色 / 暗色 / 跟随系统三种主题
- 界面默认中文，可切换英文（i18n）
- 输入框输入 `/` 弹出斜杠命令补全（配方、内置命令，支持方向键与 Tab）
- 快捷键统一注册并可在「设置 → 快捷键」查看、搜索、重新绑定与恢复默认；命令面板（`Ctrl+K`）显示快捷键。默认包括 `Ctrl+,` 设置、`Ctrl+N` 新建会话、`Ctrl+F` 会话内查找、`Ctrl+J` 终端、`Ctrl+Shift+E` 文件面板、`Ctrl+B` 左侧栏、`Alt+↑/↓` 上/下一个会话、`Escape` 停止生成、`F2` 重命名会话、`Ctrl+Shift+T` / `Ctrl+Shift+W` 新建/关闭终端标签
- 启动时恢复上次的窗口大小、位置与最大化状态，并重新打开该工作区上次使用的会话
- 「关于」页显示当前版本，可检查 GitHub 最新发布并在有新版本时提供下载入口
- 工作区支持重命名、在文件夹显示、复制/打开目录、归档与删除（只影响列表，不删除磁盘文件）；会话可通过 `···` 菜单「移动到工作区」迁到其他工作区
- 会话导出支持 Markdown 或 JSON（设置 → 通用），文件编辑支持 `Ctrl+S` 保存
- 思考内容默认折叠，可在通用设置中选择默认展开；斜杠菜单显示参数提示
- 工具产生的结构化 diff 渲染（打过补丁的内置智能体后端会为 write/edit 回传 diff）
- Windows 中文编码修复（内置智能体后端的 PowerShell UTF-8 预置）
- 按模型能力画像注入工具可靠性约束，连续解析失败后降级为纯文本
- 六家国产 provider 预置（DeepSeek / 通义 / GLM / Kimi / 豆包 / MiniMax 编程套餐）
- Ztheme `cssVars` 主题导入
- 浏览器端连接同一个 ACP 端点

默认后端能力（模型、工具、MCP、会话存储）由内置 goose 后端提供；启用外部后端时由对应 ACP 智能体自行提供。Zoder 负责界面、主题、密钥与后端进程生命周期。

## 依赖

- Node.js ≥ 20.19
- Rust stable（`cargo` 在 PATH 中）
- 内置智能体后端（goose 1.62.0 CLI 或桌面端）
- Playwright 端到端测试使用本机 Chrome（`channel: "chrome"`）

## 准备 sidecar

Tauri 构建要求内置智能体后端二进制 `apps/desktop/src-tauri/binaries/zoder-engine-x86_64-pc-windows-msvc.exe` 存在（已 gitignore）。任选一种：

- 用 `powershell -File scripts/build-goose.ps1` 构建打过补丁的内置智能体后端（推荐，M2 起）；
- 把 goose 1.62.0 的 `goose.exe` 复制并重命名为该路径；
- 或开发时设置环境变量 `ZODER_GOOSE_BIN` 指向内置智能体后端可执行文件。

### 构建打过补丁的内置智能体后端

```powershell
powershell -File scripts/build-goose.ps1
```

脚本会把内置智能体后端源码（`.build/goose`）重置到 tag `v1.62.0`、应用 `patches/goose/*.patch`、用 features（`acp-http,rustls-tls,system-keyring,bundled-mcp,scheduler,tree-sitter,platform-apps,chat-recall,code-mode`）构建，并以唯一临时文件加锁的方式替换 sidecar 二进制；同一时间只允许一个构建实例运行。不要提交 `.build/`。

## 国产 provider 预置

首次启动会写入六个 provider 配置，Key 通过环境变量提供：

| provider | 环境变量 |
|----------|----------|
| DeepSeek | `DEEPSEEK_API_KEY` |
| 通义千问 | `DASHSCOPE_API_KEY` |
| 智谱 GLM | `ZHIPU_API_KEY` |
| Kimi | `MOONSHOT_API_KEY` |
| 豆包（火山方舟） | `ARK_API_KEY` |
| MiniMax（编程套餐） | `MINIMAX_API_KEY` |

豆包的模型名必须是方舟接入点 ID（`ep-...`）；预置里是占位值，使用前需改成自己的接入点。

MiniMax 使用编程套餐（M Plan）的订阅 Key（`sk-cp-...`），走国内 OpenAI 兼容端点 `https://api.minimax.cn/v1/chat/completions`，预置模型为 `MiniMax-M4`、`MiniMax-M3.1-Flash`、`MiniMax-M3`。M Plan Key 与按量付费 Key 不通用；国际站需把 `base_url` 改为 `https://api.minimax.io/v1/chat/completions`。

### 应用内切换与 Key 管理

- 顶部“厂商”下拉在会话内切换 provider，模型下拉随服务端 `configOptions` 自动刷新，并按 provider 记住上次选择的模型；
- “设置” → “模型” 展示模型供应商列表，点“编辑”可在同一表单里配置该供应商的 API 密钥、API 地址、环境变量名、超时、重试次数和模型目录；
- 内置供应商的 Key 按厂商写入 Windows 凭据管理器（account 为 `deepseek`/`qwen`/`glm`/`kimi`/`doubao`/`minimax`）；自定义供应商使用其 ID 作为 account；
- 可“添加模型供应商”创建任意 OpenAI 兼容服务（写入内置智能体后端配置目录的 `custom_providers/`），自定义供应商可删除并同时清除其 Key；内置供应商不可删除；
- 供应商编辑支持“保留思考内容”与每模型思考回放格式（`reasoning_content` / `content_prepend` / `content_xml`）；保存时按模型名合并，保留手工添加的隐藏字段；损坏的供应商 JSON 可在新建同名供应商时覆盖修复；
- Key 与供应商配置保存后需重启应用，sidecar 才会注入对应环境变量。

### 定时计划

“设置” → “定时计划” 可创建按 CRON 执行的提示词任务：

- 任务名称即调度 ID，支持中文与常见标点，仅拒绝文件名非法字符、Windows 保留名和以句点/空格结尾的名称；提示词在每次运行时发送给智能体；
- 提供每小时、每天、每周等 CRON 预设，也可直接填写 5 段表达式；
- 任务可修改执行频率、暂停、恢复、立即运行或删除，可展开查看最近 5 次运行并打开对应会话；调度只在应用运行期间生效；
- 构建脚本已启用 `scheduler` feature，sidecar 以 `serve --enable-scheduler` 启动。

### 配方

“设置” → “配方” 可把常用提示词保存为配方：

- 编辑器支持标题、描述、指令、活动消息与活动按钮、参数、提供商/模型、扩展、响应 JSON Schema 和子配方；
- 参数会从指令、消息和活动中的 `{{参数名}}` 自动检测，也可手动添加并设置类型与是否必填；
- 扩展可从已配置的扩展中选择，留空使用默认扩展；
- 支持导入配方：粘贴 goose 配方链接，或粘贴/选择 YAML 或 JSON 配方文件；
- 子配方支持「创建新子配方」（保存为新配方并引用）和「添加已有」（从配方库选择），可设置顺序执行与预配置值；
- 已关联定时计划或斜杠命令的配方会显示对应标记；
- 可新建、编辑和删除配方；点「开始对话」会用该配方新开一个会话；
- 每个配方可「复制链接」（goose deeplink）或「导出 YAML」到当前工作区；
- 编辑已有配方时会保留界面上未展示的字段（如 author、retry）。

### 技能

“设置” → “技能” 管理内置后端发现的技能（`SKILL.md`）：

- 列出全局与当前项目技能，只读技能（例如内置或插件提供）不可编辑；
- 可新建技能并选择保存到当前项目（`.agents/skills/`）或全局；
- 支持编辑名称、描述、内容和删除可写技能，可导出技能 JSON 或从 JSON 文件/粘贴内容导入（项目或全局）。

客户端默认启用技能使用引导（bootstrap v4）：每个会话开始时通过应用配置目录的 `AGENTS.md` 要求模型先检查并加载适用技能。内置 `brainstorm` / `debug` / `plan` / `tdd` / `verify` 五个技能，覆盖新功能设计、故障排查、重构计划、测试驱动和完成前验证。设置环境变量 `ZODER_DISABLE_SKILL_BOOTSTRAP=1` 可关闭引导。

### 扩展

“设置” → “扩展” 按 goose 官方目录展示扩展：

- “默认扩展”是已启用的官方扩展，“可用扩展”是尚未启用的官方扩展，二者都只能启用或停用；
- 自行添加的扩展单独列出，可启用、停用或移除；
- 启用可用扩展会写入 goose 配置，修改在新会话或重启后生效；
- 官方扩展保留英文名称，简介随界面语言显示中文或英文；自行添加的扩展显示其原始简介；
- 加载扩展配置时的警告会显示在该页。

### 应用

“设置” → “应用” 管理对话或导入生成的 goose 应用：

- 列出应用名称、简介和来源；内置应用不可删除，自定义应用可删除；
- 「预览」在沙箱 iframe 中渲染应用 HTML；
- 「导出」把应用 HTML 写入当前工作区（`<名称>.html`）；
- 「导入应用」支持选择 HTML 文件或粘贴 HTML 内容。

### 界面语言

“设置” → “通用” 可在中文和 English 之间切换，默认中文，选择保存在本机。界面外壳、聊天、对话框和设置页均已接入翻译；用户内容、工具输出和模型回复保持原文。

同一页还可以设置聊天内容宽度（自适应 / 窄 / 标准 / 宽 / 超宽，居中显示）和界面字号（小 / 默认 / 大 / 特大），设置保存在本机。

### 能力画像与降级

首次启动会在隔离配置目录写入 `capabilities.json`（与 `config.yaml` 同目录），按模型声明三项开关：

- `strict_arguments`：参数必须是单个严格 JSON 对象，禁止围栏、注释与尾随逗号；
- `one_tool_per_turn`：每轮最多调用一个工具，等待结果后再继续；
- `plain_text_fallback`：工具连续失败后停止调用，改用纯文本说明。

文件只在缺失时创建，可直接编辑（支持 `*` 通配项），修改后重启应用生效。sidecar 会把启用的约束追加到系统提示；工具参数连续 3 次解析失败时，错误结果会要求模型停止调用工具、用纯文本说明剩余工作并询问用户。

### 项目上下文

启动时读取工作区及其父目录（直到 git 根）的 `.goosehints`、`AGENTS.md`、`CLAUDE.md`，拼接到系统提示；全局提示可放在内置智能体后端配置目录。文件名列表由 `config.yaml` 的 `CONTEXT_FILE_NAMES` 控制，已有配置在缺失时会自动补上这一行。

## 工作区信任

打开工作区时会先询问是否信任；选择“不加载并打开”时，不会加载项目的 `AGENTS.md` / 技能 / hooks / 插件 / MCP / agents / 配方 / checks（全局内容仍照常加载）。信任决定可在 “设置” → “工作区” 中随时更改，并只对之后新建的会话生效，已打开的会话保持不变。

## 命令规则

工具调用前会按命令前缀检查规则。用户级规则放在内置智能体后端配置目录的 `command_rules.yaml`，项目级规则放在 `<workspace>\.zoder\command_rules.yaml`。项目级规则只能收紧（`prompt`/`forbidden`），不能放行；`allow` 请写在用户级规则。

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
```

决策强度为 `forbidden > prompt > allow`。内置规则覆盖破坏性命令（如 `rm`、`format`、`git reset --hard`）以及 shell/解释器（`bash`、`powershell`、`cmd`、`node`、`python` 等），是用户 `allow` 不能覆盖的硬底线。`auto` 模式不弹审批，遇到 `prompt` 规则会直接拒绝；需要执行时切到 `approve` 或添加 `allow` 规则。

审批框里的“始终允许”只记住安全前缀（例如 `git status`），不会把整个 shell 工具设为永久放行；shell/解释器前缀（`bash -c`、`powershell -Command`、`node -e` 等）不会被记住。显式 `prompt`/`forbidden` 规则优先于学习到的 `allow`；要让“始终允许”生效，请删除或改写该规则。“始终拒绝”会记住命令的前 3 个 token（含参数，因此也可以精确拒绝解释器调用），比只记程序名更精确。`2>&1`/`1>&2` 等流合并不会让 `allow` 降级；写入文件的重定向仍会要求审批。

## 开发

调试构建会加载 `http://localhost:5199`（`tauri.conf.json` 的 `devUrl`），先启动 Vite：

```powershell
npm --prefix ui install
npm --prefix ui run dev
```

另开终端启动桌面端：

```powershell
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml
```

开发时可设置 `ZODER_WORKSPACE` 指定默认工作区（否则为主目录）：

```powershell
$env:ZODER_WORKSPACE='G:\rustcode'
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml
```

若要验证生产资源路径，先构建前端再跑 release：

```powershell
npm --prefix ui run build
cargo run --release --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
```

`custom-protocol` 是 release 的必需特性；不启用时窗口会去连 `http://localhost:5199` 而不是加载内嵌前端。构建 release 前先退出已运行的 Zoder；运行中的 sidecar 会锁住 `target/release` 下的可执行文件，Tauri 无法替换。

应用启动行为：

1. 单实例：重复启动会激活已打开的 Zoder 窗口并退出；
2. 在 `%LOCALAPPDATA%\Zoder\goose-home` 写入隔离的内置智能体后端配置与 DeepSeek provider；
3. 分配一个空闲端口并生成一次性令牌，启动 `goose serve`；
4. sidecar 加入 Windows Job Object，应用被强制结束（包括正常关闭以外的退出）时 sidecar 也会结束；
5. sidecar 启动失败会弹出错误对话框并显示原因；
6. 打开 1280×800 窗口加载 `ui/dist`。

首次使用：打开“设置”，保存 DeepSeek API Key（写入 Windows 凭据管理器），重启应用后生效。

## 打包（NSIS）

```powershell
powershell -File scripts/build-installer.ps1
```

脚本会构建前端，并用锁定版本的 Tauri CLI 生成 NSIS 安装包；内置智能体后端 sidecar 需先由 `scripts/build-goose.ps1` 准备好。构建前先退出 Zoder；运行中的 sidecar 会锁住 `target\release` 下的可执行文件，Tauri 无法替换。输出：

`apps/desktop/src-tauri/target/release/bundle/nsis/Zoder_<version>_x64-setup.exe`

如果仓库不在 C 盘，脚本会把 `TEMP`/`TMP` 指向 `.build/tmp`，避免 Tauri 跨盘移动 NSIS 工具失败。安装包默认未签名；提供以下环境变量即可启用 Windows 代码签名：

- `ZODER_WINDOWS_CERT_THUMBPRINT`：证书指纹；
- `ZODER_WINDOWS_TIMESTAMP_URL`：时间戳服务（可选）；
- `ZODER_WINDOWS_SIGN_COMMAND`：自定义签名命令（与指纹二选一）。

自动更新使用 Tauri updater：应用通过签名 manifest 检查版本，发现新版本可直接下载并安装。发布时需要 `TAURI_SIGNING_PRIVATE_KEY` 与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` Secrets；`release.yml` 会生成并上传 `latest.json`、安装包与签名。

## 浏览器/手机配对

桌面端“设置” → “开始局域网配对”，应用会启动内置静态前端服务并显示链接。手机与电脑连同一局域网，在手机浏览器打开链接即可使用同一 ACP 会话。

- 链接载荷放在 URL `#` 片段中（不会进入 HTTP 请求行或日志）；链接包含配对令牌，打开后换取的每客户端令牌可在设置中单独断开；
- 首次使用可能需要在 Windows 防火墙中允许 Zoder 访问专用网络；
- 配对服务只绑定链接中公布的局域网地址（无局域网地址时仅监听 127.0.0.1），ACP 仍绑定在 127.0.0.1，由应用内的 WebSocket 代理转发；
- 桌面 WebView 不直接持有 sidecar 密钥：应用启动时生成独立票据，通过 WebSocket 子协议交给本机回环代理，票据不进入 URL；代理只接受 `/acp` 升级请求并注入真实密钥；
- 应用退出后配对服务随之结束。
- 配对页启动后请求 `/config.json` 获取版本、只读状态、品牌与 feature；请求失败或格式非法时回退到链接与本地设置。可在 `%LOCALAPPDATA%\Zoder\config.json` 写 `branding.name` 与 `features` 覆盖（最大 16 KB），`workspace` 只在携带有效客户端 token 时返回，响应不包含任何 token 或密钥。

开发调试仍可用 Vite（见“开发”）。

## 本地控制

“设置” → “配对” 底部的“本地控制”默认关闭。启动后只监听 `127.0.0.1` 的随机端口，请求需要 `Authorization: Bearer <token>`，并拒绝带浏览器 `Origin` 的请求。端口写入 `%LOCALAPPDATA%\Zoder\local-control.json`，token 单独保存在 `local-control.token`。

- 可用方法：`app.version`、`local-control.capabilities`、`session.list`、`session.open`、`prompt.send`、`permission.answer`、`schedule.run`；
- “能力分组”可分别启停会话、提示词、审批与定时计划；未列出的分组会返回 `-32002`，`app.version` 与 `local-control.capabilities` 始终可用；
- 勾选“只读模式”后，服务端只允许 `app.version`、`local-control.capabilities` 和 `session.list`；发送提示词、审批、打开会话和运行计划会返回 `-32001`；
- 只读开关与能力分组在服务运行期间锁定，修改后需停止再启动；
- `scripts/zoderctl.ps1 capabilities` 可查看当前模式和每个方法的 `readOnly` / `destructive` 注解。

## 外部后端与远程工作区

外部 ACP 后端与远程工作区默认由特性开关隐藏：先在「设置 → 功能开关」打开「外部 ACP 后端」和/或「远程工作区」，对应设置页才会出现。

- 「设置 → 后端」管理外部 ACP 后端配置，支持 stdio 本机进程、WebSocket 服务与内置预设（Claude Code、Codex、Gemini CLI、`goose acp`）。内置 goose 仍是默认后端；同一时间只有一个活动后端，切换会停止旧连接与旧后端子进程，会话和工作区按后端隔离。
- 首次保存或连接 stdio / SSH 配置前必须确认命令与参数，修改命令后需要重新确认；测试连接遵循同一套确认，尚未确认的配置只做静态检查。stdio 工作目录可留空，留空时继承 Zoder 当前工作目录。
- 外部后端不会继承 Zoder 对内置 goose 的补丁行为（工作区信任、命令策略、工具输出脱敏、hooks 等）；连接确认与设置页会显示风险提示。goose 专属入口（配方、定时计划、技能等）在外部后端按能力隐藏或禁用；MCP 配置按后端隔离，外部后端不会自动继承本机 MCP 条目。
- WebSocket 后端只接受 `wss://`，或回环上的 `ws://127.0.0.1`。非回环的明文 `ws://` 会被**直接拒绝且没有绕过开关**；token 不能放在 URL 查询串里，只保存在凭据管理中。
- 「设置 → 远程工作区」管理 SSH 配置（密钥文件路径或 agent 认证，没有密码输入框），可测试、连接与断开。连接后远程文件浏览为只读，可在终端面板新建 `SSH: <名称>` 标签；终端输出不会发送给模型。
- 远程工作区**不是沙箱**：远端命令以该 SSH 用户的权限执行，Zoder 不加第二层隔离。客户端只把 SFTP 路径收敛在工作区根内，挡的是软链与 `..` 造成的意外越界，**不挡恶意远端主机**。
- 主机密钥校验由 `ssh.exe` 承担（`StrictHostKeyChecking=yes`）：首次连接必须自行经带外渠道确认指纹，known_hosts 里只有 `ssh.exe` 登记的条目才生效；Zoder 自己不保存也不比对主机指纹。

## 测试

```powershell
npm --prefix ui test -- --run
npm --prefix ui run test:e2e
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

端到端测试使用 `ui/e2e/fake-agent.mjs` 和 `vite preview`，不依赖真实 API Key。不设 `ZODER_E2E_PORT` 时三个端口分别是 preview 4173 / fake-agent 4399 / 桥 4400；设成单个端口 `<n>` 会同时移开三个口（`<n>` / `<n>+1` / `<n>+2`），也可用 `<preview>,<fake>,<bridge>` 逗号形态精确指定。Windows 动态保留端口段时用它避开，见 `docs/runbook.md` §8。

引擎设置以 `ui/src/settings/engine.json` 为唯一清单，生成文档见 [docs/engine-settings.md](docs/engine-settings.md)；`npm run check:engine-settings` 校验清单、i18n 与文档一致性，`npm run test:engine-settings` 覆盖清单规则。

## 真实后端验收清单

- 多轮中文聊天，流式渲染正常；
- 选择工作区后，左侧“文件”标签能展开项目树并预览文本文件；
- 让内置智能体后端列目录或读文件，出现工具卡片；
- 切到 `approve` 模式，工具调用弹出审批并显示参数；
- 关闭应用后端口释放，后端子进程（`zoder-engine.exe`）退出；
- 浏览器打开配对链接，能看到同一会话。

## 已知限制（M2 Phase A）

- diff 由打过补丁的内置智能体后端的 write/edit 工具回传；shell 内改文件不会产生 diff 卡片；
- 项目树仅桌面端可浏览；文件预览可编辑并保存；浏览器模式只能聊天与看会话；
- PDF 预览依赖 WebView2 内置查看器；音视频通过 `127.0.0.1` 回环媒体服务流式播放，只放行当前文件，切换或关闭预览后失效；
- HTML 预览通过 `{ticket}.localhost` 子域的回环静态服务加载同目录资源，绝对路径也可用；iframe 使用 `sandbox="allow-scripts"`（无 same-origin），CSP 只允许该子域源，外部 CDN、图片与网络请求会被阻止；
- 生成中不能切换工作区；
- 精简 sidecar 不含本地推理、语音与 AWS/云厂商；需要时恢复默认 features 并安装 libclang；
- 工具参数修复、能力画像、Windows UTF-8、ACP diff、审批重放与 hooks 由打过补丁的内置智能体后端提供，需先运行 `scripts/build-goose.ps1`；
- 能力画像属于提示级约束，模型仍可能不遵守；真实模型对比评测待更多 Key/余额可用后进行；
- 项目提示读取 `.goosehints`、`AGENTS.md`、`CLAUDE.md`；支持 Claude `settings.json` 的 command/http/mcp_tool/prompt/agent hooks（args、async、`if`、`shell`、`statusMessage`、`hookSpecificOutput`、`additionalContext`、`asyncRewake` 等），并加载已启用 Claude 插件的 `hooks/hooks.json`（项目级 `enabledPlugins`/`disabledPlugins` 按会话生效，`enabledPlugins: false` 按用户 < 项目 < 项目本地设置覆盖；插件启用/停用与 hooks 变更自动失效缓存；越出插件缓存目录的插件键会被忽略）；`SKILL.md` 与子代理 frontmatter 的 `hooks` 在加载后按会话生效；
- 这些 hooks（包括项目 `settings.json`、技能与子代理 frontmatter）以本机权限执行命令且不弹审批，只应在可信工作区使用；
- MCP 服务器在设置中按会话配置（stdio/http）并保存在本机，新建或重新打开会话后生效；
- 浏览器用配对链接换取每客户端独立令牌，可在设置中查看连接并逐个断开；校验 Origin，goose 令牌不会暴露给浏览器；停止配对后全部失效；局域网内无 TLS；
- API Key 变更后需要重启应用；
- 安装包可生成（NSIS），支持通过环境变量注入 Windows 代码签名；已接入 Tauri updater（公钥在配置中，端点指向 GitHub Releases 的 `latest.json`），发布需要签名私钥 Secrets；品牌化未完成。

## 目录

```
apps/desktop/        Tauri 壳、sidecar、密钥
ui/                  React 界面、ACP 客户端、主题
docs/                设计与实施计划
```

## 许可证

MIT，见 [LICENSE](LICENSE)。内置 goose 引擎等第三方组件的许可见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；完整依赖清单由
`python -I scripts/generate-notices.py` 生成到
[licenses/THIRD_PARTY_NOTICES.generated.md](licenses/THIRD_PARTY_NOTICES.generated.md)。
