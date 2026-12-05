import { useSyncExternalStore } from "react";

export type Language = "zh" | "en";

const STORAGE_KEY = "zoder.language";

const EN: Record<string, string> = {
  "自动": "Auto",
  "审批": "Approve",
  "智能审批": "Smart approve",
  "会话": "Sessions",
  "收起左侧栏": "Collapse sidebar",
  "打开左侧栏": "Open sidebar",
  "未选择项目": "No project",
  "调整左侧栏宽度": "Resize left sidebar",
  "调整右侧栏宽度": "Resize right sidebar",
  "新会话": "New chat",
  "未选择会话": "No chat selected",
  "聊天宽度": "Chat width",
  "聊天内容和输入框居中显示；自适应为占满可用宽度。":
    "Chat content and the composer are centered; auto uses the full available width.",
  "字号": "Font size",
  "小": "Small",
  "默认": "Default",
  "大": "Large",
  "特大": "Extra large",
  "自适应": "Auto",
  "窄": "Narrow",
  "标准": "Standard",
  "宽": "Wide",
  "超宽": "Extra wide",
  "请粘贴应用 HTML 或选择文件": "Paste app HTML or choose a file",
  "已导入应用“{name}”": "Imported app \"{name}\"",
  "已导出到 {path}": "Exported to {path}",
  "导出内容已生成，共 {count} 字符": "Export generated ({count} characters)",
  "删除应用“{name}”？": "Delete app \"{name}\"?",
  "已删除应用“{name}”": "Deleted app \"{name}\"",
  "导入应用": "Import app",
  "选择 goose 应用 HTML 文件，或直接粘贴 HTML 内容。":
    "Choose a goose app HTML file, or paste the HTML directly.",
  "选择应用文件": "Choose app file",
  "应用 HTML": "App HTML",
  "应用": "Apps",
  "应用由对话或导入创建，可预览、导出为 HTML 或删除。":
    "Apps are created in chats or imported here; preview, export as HTML, or delete them.",
  "刷新应用": "Refresh apps",
  "还没有应用。": "No apps yet.",
  "可删除": "Deletable",
  "预览 {name}": "Preview {name}",
  "导出 {name}": "Export {name}",
  "导出为 HTML": "Export as HTML",
  "导出": "Export",
  "关闭预览": "Close preview",
  "斜杠命令": "Slash commands",
  "厂商": "Provider",
  "模式": "Mode",
  "模型": "Models",
  "设置": "Settings",
  "收起右侧栏": "Collapse right panel",
  "打开右侧栏": "Open right panel",
  "选择或新建会话开始": "Select or create a chat to start",
  "在左侧选择项目并新建会话": "Pick a project on the left and create a chat",
  "删除会话“{name}”？此操作不可恢复。": "Delete chat \"{name}\"? This cannot be undone.",
  "读取会话导出失败：{message}": "Failed to export chat: {message}",
  "写入导出文件失败：{message}": "Failed to write export file: {message}",

  "新建会话": "New chat",
  "新建项目": "New project",
  "搜索会话": "Search chats",
  "未找到匹配的会话": "No matching chats",
  "还没有项目，点击“新建项目”开始": "No projects yet. Click \"New project\" to start.",
  "在 {name} 新建会话": "New chat in {name}",
  "在此项目新建会话": "New chat in this project",
  "尚无会话": "No chats yet",
  "导出 {title}": "Export {title}",
  "导出为 Markdown": "Export as Markdown",
  "重命名 {title}": "Rename {title}",
  "重命名": "Rename",
  "归档 {title}": "Archive {title}",
  "归档": "Archive",
  "删除 {title}": "Delete {title}",
  "删除": "Delete",
  "已归档": "Archived",
  "恢复 {title}": "Restore {title}",
  "恢复": "Restore",

  "模型工具调用解析失败，已按降级阶梯提示改用纯文本":
    "Tool call parsing failed; the model was asked to reply in plain text",
  "回到底部": "Back to bottom",
  "本轮改动 {count} 个文件": "{count} files changed this turn",

  "输入消息，Enter 发送": "Message... Enter to send",
  "停止": "Stop",
  "发送": "Send",

  "正在连接…": "Connecting...",
  "重连": "Reconnect",

  "连接中": "Connecting",
  "就绪": "Ready",
  "生成中": "Generating",
  "连接异常": "Connection error",

  "取消": "Cancel",
  "保存": "Save",
  "保存中…": "Saving...",
  "编辑": "Edit",
  "原文": "Raw",
  "预览": "Preview",
  "关闭": "Close",
  "已保存": "Saved",
  "文件内容": "File content",
  "仅显示前 500 行": "Only the first 500 lines are shown",
  "共 {count} 行": "{count} lines",
  "{count} 行": "{count} lines",
  "导出格式": "Export format",
  "默认展开思考过程": "Expand thinking by default",
  "关闭时思考内容折叠显示，点击「思考过程」展开。":
    "When off, thinking is collapsed behind a summary you can expand.",
  "思考过程": "Thinking",
  "会话导出为 Markdown 或 JSON 文件。":
    "Chats are exported as Markdown or JSON files.",
  "显示全部": "Show all",
  "收起": "Collapse",
  "文件过大，仅显示路径": "File is too large; only the path is shown",

  "文件": "Files",
  "返回文件列表": "Back to file list",
  "收起文件面板": "Collapse file panel",
  "关闭文件面板": "Close file panel",
  "搜索文件": "Search files",
  "加载中…": "Loading...",
  "搜索中…": "Searching...",
  "未找到文件": "No files found",
  "项目树仅桌面端可用": "The project tree is only available in the desktop app",
  "刷新文件树": "Refresh file tree",
  "加载失败，重试": "Failed to load. Retry",

  "新建项目面板": "New project",
  "为项目起一个名称，并选择或输入项目目录；目录不存在时会自动创建。":
    "Name the project and choose its folder; a missing folder is created automatically.",
  "项目名称": "Project name",
  "我的应用": "My app",
  "项目目录": "Project folder",
  "例如 G:\\projects\\my-app": "e.g. G:\\projects\\my-app",
  "请输入项目目录": "Enter a project folder",
  "创建中…": "Creating...",
  "创建项目": "Create project",

  "允许一次": "Allow once",
  "始终允许": "Always allow",
  "本次拒绝": "Reject once",
  "始终拒绝": "Always reject",
  "读取": "Read",
  "移动": "Move",
  "搜索": "Search",
  "执行": "Run",
  "思考": "Think",
  "网络请求": "Network",
  "切换模式": "Switch mode",
  "其他": "Other",
  "需要审批": "Approval required",

  "重命名会话": "Rename chat",
  "会话名称": "Chat name",
  "请输入会话名称": "Enter a chat name",

  "等待中": "Pending",
  "执行中": "Running",
  "已完成": "Done",
  "失败": "Failed",
  "当前是 auto 模式，该命令需要审批后才能执行。":
    "Auto mode requires approval before running this command.",
  "切换到审批模式": "Switch to approve mode",

  "暂无内容": "Nothing here",

  "通用": "General",
  "语言": "Language",
  "界面语言，默认中文。": "Interface language. Chinese is the default.",
  "启用 {name}": "Enable {name}",
  "移除 {name}": "Remove {name}",
  "移除": "Remove",
  "移除扩展“{name}”？": "Remove extension \"{name}\"?",
  "已移除扩展“{name}”": "Removed extension \"{name}\"",
  "官方扩展只能启用或停用；自行添加的扩展可以移除。":
    "Official extensions can only be toggled; user-added extensions can be removed.",
  "默认扩展（{count}）": "Default extensions ({count})",
  "可用扩展（{count}）": "Available extensions ({count})",
  "自行添加（{count}）": "User added ({count})",
  "没有已启用的默认扩展。": "No default extensions are enabled.",
  "没有可用的扩展。": "No available extensions.",
  "平台": "Platform",
  "内置": "Built-in",
  "浏览器模式无法编辑模型供应商，请在桌面端操作。":
    "Model providers can only be edited in the desktop app.",
  "供应商 ID 只能包含字母、数字、- 和 _":
    "Provider ID may only contain letters, digits, - and _",
  "显示名称不能为空": "Display name is required",
  "API 地址不能为空": "API address is required",
  "环境变量名不能为空": "Environment variable name is required",
  "至少保留一个模型": "Keep at least one model",
  "模型名称不能为空": "Model name is required",
  "上下文上限必须是正整数": "Context limit must be a positive integer",
  "已保存，重启应用后生效": "Saved. Restart the app to apply.",
  "清除该供应商的 API 密钥？": "Clear this provider's API key?",
  "密钥已清除，重启应用后生效":
    "Key cleared. Restart the app to apply.",
  "删除模型供应商“{name}”？": "Delete provider \"{name}\"?",
  "已删除，重启应用后生效": "Deleted. Restart the app to apply.",
  "新建模型供应商": "New provider",
  "供应商 ID": "Provider ID",
  "例如 openrouter": "e.g. openrouter",
  "显示名称": "Display name",
  "例如 OpenRouter": "e.g. OpenRouter",
  "API 密钥": "API key",
  "已配置，留空保持不变": "Configured; leave blank to keep",
  "未配置（环境变量 {name}）": "Not configured (env {name})",
  "清除密钥": "Clear key",
  "密钥写入 Windows 凭据管理器；重启应用后注入环境变量。":
    "The key is stored in Windows Credential Manager and injected as an environment variable after a restart.",
  "自定义设置": "Custom settings",
  "API 地址": "API address",
  "环境变量名": "Environment variable",
  "超时（秒）": "Timeout (s)",
  "重试次数": "Retries",
  "模型目录": "Model catalog",
  "模型名称 {index}": "Model name {index}",
  "模型名称": "Model name",
  "上下文上限 {index}": "Context limit {index}",
  "上下文上限（tokens）": "Context limit (tokens)",
  "删除模型 {index}": "Delete model {index}",
  "删除模型": "Delete model",
  "添加模型": "Add model",
  "模型供应商": "Model providers",
  "填入各提供商的 API 密钥即可使用其模型；保存后重启应用生效。":
    "Enter each provider's API key to use its models. Restart the app after saving.",
  "自定义": "Custom",
  "编辑 {name}": "Edit {name}",
  "删除 {name}": "Delete {name}",
  "添加模型供应商": "Add provider",
  "HTTP 地址不能为空": "HTTP address is required",
  "命令不能为空": "Command is required",
  "名称不能为空": "Name is required",
  "已存在同名 MCP 服务器": "An MCP server with this name already exists",
  "已保存修改，新建或重新打开会话后生效":
    "Changes saved. Create or reopen a chat to apply.",
  "已添加，新建或重新打开会话后生效":
    "Added. Create or reopen a chat to apply.",
  "已移除，新建或重新打开会话后生效":
    "Removed. Create or reopen a chat to apply.",
  "MCP 服务器按会话启动，配置保存在本机；新建会话或重新打开会话后生效。":
    "MCP servers start per chat and are stored locally. Create or reopen a chat to apply.",
  "正在编辑：{name}": "Editing: {name}",
  "名称": "Name",
  "传输方式": "Transport",
  "HTTP 地址": "HTTP address",
  "请求头（每行 KEY=VALUE）": "Headers (KEY=VALUE per line)",
  "命令": "Command",
  "参数（空格分隔）": "Arguments (space separated)",
  "环境变量（每行 KEY=VALUE）": "Environment (KEY=VALUE per line)",
  "保存修改": "Save changes",
  "添加": "Add",
  "取消编辑": "Cancel editing",
  "还没有配置 MCP 服务器。": "No MCP servers configured.",
  "浅色": "Light",
  "深色": "Dark",
  "跟随系统": "System",
  "已应用：{name}": "Applied: {name}",
  "未命名主题": "Untitled theme",
  "JSON 解析失败，请检查格式": "Invalid JSON. Check the format.",
  "Ztheme 主题": "Ztheme",
  "粘贴主题 registry JSON，或选择本地文件。应用后会立即生效并保存。":
    "Paste theme registry JSON or choose a local file. Applying it takes effect immediately and is saved.",
  "外观": "Appearance",
  "主题 JSON": "Theme JSON",
  "选择主题文件": "Choose theme file",
  "应用主题": "Apply theme",
  "复制当前主题": "Copy current theme",
  "还没有保存的主题": "No saved theme yet",
  "已复制当前主题": "Current theme copied",
  "复制失败": "Copy failed",
  "已断开 {name}": "Disconnected {name}",
  "浏览器模式不支持发起局域网配对，请在桌面端操作。":
    "LAN pairing is only available in the desktop app.",
  "局域网配对": "LAN pairing",
  "启动后生成一条链接，手机或平板在同一局域网打开即可使用当前会话。":
    "Start pairing to get a link; open it on a phone or tablet on the same LAN to use the current chat.",
  "开始局域网配对": "Start pairing",
  "配对已停止": "Pairing stopped",
  "停止配对": "Stop pairing",
  "浏览器配对链接": "Pairing link",
  "手机与电脑需在同一局域网；首次使用可能需要在 Windows 防火墙中允许 Zoder。拿到链接的人可以操作当前工作区，用完请停止配对。":
    "The phone and computer must be on the same LAN; on first use Windows Firewall may need to allow Zoder. Anyone with the link can control the current workspace, so stop pairing when done.",
  "已连接的客户端": "Connected clients",
  "还没有设备连接；打开配对链接后会出现在这里。":
    "No devices connected yet. They appear here after opening the pairing link.",
  "{count} 个连接": "{count} connection(s)",
  "断开 {name}": "Disconnect {name}",
  "断开": "Disconnect",
  "每小时": "Hourly",
  "每天 9:00": "Daily at 9:00",
  "每周一 9:00": "Mondays at 9:00",
  "从未运行": "Never",
  "任务名称、提示词和执行频率不能为空":
    "Task name, prompt, and schedule are required",
  "已创建定时任务“{name}”": "Created scheduled task \"{name}\"",
  "删除定时任务“{name}”？": "Delete scheduled task \"{name}\"?",
  "已删除定时任务“{name}”": "Deleted scheduled task \"{name}\"",
  "“{name}”本次运行已取消": "\"{name}\" run cancelled",
  "“{name}”已运行完成": "\"{name}\" finished running",
  "按 CRON 表达式定时执行提示词；任务在应用启动期间由内置后端调度。":
    "Run prompts on a CRON schedule. Tasks are scheduled by the backend while the app is running.",
  "新建定时任务": "New scheduled task",
  "任务名称": "Task name",
  "例如 每日代码巡检": "e.g. Daily code check",
  "提示词": "Prompt",
  "任务提示词": "Task prompt",
  "每次运行时发送给智能体的指令": "Instruction sent to the agent on each run",
  "执行频率（CRON）": "Schedule (CRON)",
  "执行频率": "Schedule",
  "创建定时任务": "Create task",
  "还没有定时任务。": "No scheduled tasks yet.",
  "已暂停": "Paused",
  "运行中": "Running",
  "立即运行 {name}": "Run {name} now",
  "立即运行": "Run now",
  "运行中…": "Running...",
  "{action} {name}": "{action} {name}",
  "暂停": "Pause",
  "上次运行：{time}": "Last run: {time}",
  "运行记录 {name}": "Run history for {name}",
  "运行记录": "Run history",
  "还没有运行记录。": "No runs yet.",
  "文本": "Text",
  "数字": "Number",
  "布尔": "Boolean",
  "日期": "Date",
  "选择": "Select",
  "必填": "Required",
  "可选": "Optional",
  "运行时询问": "Ask at run time",
  "配方标题不能为空": "Recipe title is required",
  "指令和消息至少填写一项": "Provide instructions or a message",
  "配方已保存": "Recipe saved",
  "删除配方“{name}”？": "Delete recipe \"{name}\"?",
  "已删除配方“{name}”": "Deleted recipe \"{name}\"",
  "编辑配方": "Edit recipe",
  "新建配方": "New recipe",
  "标题": "Title",
  "配方标题": "Recipe title",
  "例如 代码审查": "e.g. Code review",
  "描述": "Description",
  "配方描述": "Recipe description",
  "这个配方做什么": "What this recipe does",
  "指令": "Instructions",
  "发送给模型的系统指令，可用 {{参数名}}":
    "System instructions for the model; supports {{parameter}}",
  "配方指令": "Recipe instructions",
  "例如：你是代码审查助手，检查 {{path}} 中的改动":
    "e.g. You are a code reviewer. Check the changes in {{path}}",
  "活动": "Activities",
  "显示在配方聊天窗口顶部的消息，支持 Markdown":
    "Message shown at the top of the recipe chat; supports Markdown",
  "配方消息": "Recipe message",
  "为你的配方输入面向用户的介绍消息":
    "Enter an introduction message for your recipe",
  "活动按钮": "Activity buttons",
  "新活动": "New activity",
  "添加新活动…": "Add activity...",
  "添加活动": "Add activity",
  "删除活动 {index}": "Delete activity {index}",
  "参数": "Parameters",
  "自动从指令、消息和活动中的 {{参数名}} 检测，也可以手动添加。":
    "Detected from {{parameter}} in instructions, messages, and activities; you can also add them manually.",
  "参数名 {index}": "Parameter name {index}",
  "参数说明 {index}": "Parameter description {index}",
  "说明": "Description",
  "参数类型 {index}": "Parameter type {index}",
  "参数要求 {index}": "Parameter requirement {index}",
  "删除参数 {index}": "Delete parameter {index}",
  "还没有参数。": "No parameters yet.",
  "新参数名": "New parameter name",
  "输入参数名…": "Enter a parameter name...",
  "添加参数": "Add parameter",
  "运行设置": "Run settings",
  "提供商（可选）": "Provider (optional)",
  "配方提供商": "Recipe provider",
  "留空使用默认提供商": "Leave blank for the default provider",
  "模型（可选）": "Model (optional)",
  "配方模型": "Recipe model",
  "留空使用默认模型": "Leave blank for the default model",
  "扩展（可选）": "Extensions (optional)",
  "选择运行此配方时可用的扩展，留空使用默认扩展。":
    "Choose the extensions available when this recipe runs; leave blank for the defaults.",
  "配方扩展 {name}": "Recipe extension {name}",
  "还没有可选的扩展。": "No extensions available.",
  "保存配方": "Save recipe",
  "配方": "Recipes",
  "把常用提示词保存为配方，便于重复使用。":
    "Save reusable prompts as recipes.",
  "还没有配方。": "No recipes yet.",
  "定时": "Scheduled",
  "开始对话 {name}": "Start chat with {name}",
  "用该配方开始新对话": "Start a new chat with this recipe",
  "开始对话": "Start chat",
  "响应 JSON Schema 不是合法 JSON": "Response JSON Schema is not valid JSON",
  "响应 JSON Schema": "Response JSON Schema",
  "收起编辑器": "Close editor",
  "打开编辑器": "Open editor",
  "使用 JSON Schema 格式定义 AI 响应的期望结构。":
    "Use JSON Schema to define the expected AI response structure.",
  "子配方": "Sub-recipes",
  "创建新子配方": "Create sub-recipe",
  "添加已有": "Add existing",
  "子配方是可在执行过程中作为工具调用的配方，支持多步工作流和可复用组件。":
    "Sub-recipes can be called as tools during execution; they enable multi-step workflows and reusable components.",
  "顺序执行": "Sequential",
  "编辑子配方 {name}": "Edit sub-recipe {name}",
  "删除子配方 {name}": "Delete sub-recipe {name}",
  "还没有子配方。": "No sub-recipes yet.",
  "添加子配方": "Add sub-recipe",
  "编辑子配方": "Edit sub-recipe",
  "子配方可在执行过程中作为工具调用。":
    "Sub-recipes can be called as tools during execution.",
  "从配方库选择": "Choose from recipe library",
  "手动填写路径": "Enter path manually",
  "路径": "Path",
  "子配方路径": "Sub-recipe path",
  "子配方描述": "Sub-recipe description",
  "重复调用时顺序执行": "Run sequentially when repeated",
  "预配置值": "Pre-configured values",
  "子配方值名 {index}": "Sub-recipe key {index}",
  "子配方值 {index}": "Sub-recipe value {index}",
  "添加值": "Add value",
  "确定": "Apply",
  "子配方名称和路径不能为空": "Sub-recipe name and path are required",
  "已存在同名子配方": "A sub-recipe with this name already exists",
  "创建并保存一个配方，然后把它作为工具加入当前配方。":
    "Create and save a recipe, then add it to this recipe as a tool.",
  "工具名称": "Tool name",
  "子配方标题": "Sub-recipe title",
  "子配方指令": "Sub-recipe instructions",
  "工具描述": "Tool description",
  "子配方工具描述": "Sub-recipe tool description",
  "创建并添加": "Create and add",
  "子配方名称、标题、描述和指令不能为空":
    "Sub-recipe name, title, description, and instructions are required",
  "找不到刚创建的子配方": "The newly created sub-recipe could not be found",
  "子配方已创建并添加": "Sub-recipe created and added",
  "导入配方": "Import recipe",
  "粘贴 goose 配方链接，或粘贴/选择 YAML 或 JSON 配方文件。":
    "Paste a goose recipe link, or paste/choose a YAML or JSON recipe file.",
  "配方链接": "Recipe link",
  "或": "or",
  "配方文件内容": "Recipe file content",
  "粘贴 YAML 或 JSON 内容": "Paste YAML or JSON content",
  "选择配方文件": "Choose recipe file",
  "导入中…": "Importing...",
  "导入": "Import",
  "已复制配方链接": "Recipe link copied",
  "复制链接 {name}": "Copy link for {name}",
  "复制配方链接": "Copy recipe link",
  "导出 YAML {name}": "Export YAML for {name}",
  "导出 YAML": "Export YAML",
  "已复制配方 YAML": "Recipe YAML copied",
  "配方已导入": "Recipe imported",
  "请粘贴配方链接或内容": "Paste a recipe link or content",
  "参数名": "Parameter name",
  "标题、描述和指令不能为空":
    "Title, description, and instructions are required",
  "初始提示词": "Initial prompt",
  "（可选）配方启动时预填的提示词":
    "(Optional) Prompt pre-filled when the recipe starts",
  "配方启动时预填的提示词": "Prompt pre-filled when the recipe starts",
  "高级选项": "Advanced options",
  "活动、参数、模型、扩展、响应 schema、子配方":
    "Activities, parameters, model, extensions, response schema, sub-recipes",
  "技能名称和内容不能为空": "Skill name and content are required",
  "技能已保存": "Skill saved",
  "删除技能“{name}”？": "Delete skill \"{name}\"?",
  "已删除技能“{name}”": "Deleted skill \"{name}\"",
  "编辑技能": "Edit skill",
  "新建技能": "New skill",
  "技能名称": "Skill name",
  "技能描述": "Skill description",
  "技能内容": "Skill content",
  "这个技能何时使用": "When to use this skill",
  "技能说明与步骤（Markdown）": "Skill instructions and steps (Markdown)",
  "保存位置": "Save location",
  "当前项目": "Current project",
  "全局": "Global",
  "项目": "Project",
  "保存技能": "Save skill",
  "技能": "Skills",
  "技能会在相关任务中作为提示词加载，可保存到当前项目或全局。":
    "Skills are loaded as prompts for related tasks and can be saved to the current project or globally.",
  "还没有技能。": "No skills yet.",
  "只读": "Read-only",
  "内容": "Content",
  "添加自定义扩展": "Add custom extension",
  "扩展名称": "Extension name",
  "输入扩展名称…": "Enter an extension name...",
  "类型": "Type",
  "扩展描述": "Extension description",
  "可选描述…": "Optional description...",
  "例如：npx -y @modelcontextprotocol/my-extension":
    "e.g. npx -y @modelcontextprotocol/my-extension",
  "超时": "Timeout",
  "环境变量": "Environment variables",
  "请求头": "Headers",
  "添加键值对；填写名称和值后自动保存。":
    "Add key/value pairs; filled rows are saved automatically.",
  "键 {index}": "Key {index}",
  "值 {index}": "Value {index}",
  "变量名": "Variable name",
  "值": "Value",
  "删除键值对 {index}": "Delete pair {index}",
  "扩展名称不能为空": "Extension name is required",
  "超时必须为正整数": "Timeout must be a positive integer",
  "已添加扩展“{name}”": "Added extension \"{name}\"",
  "添加扩展": "Add extension",
  "工具调用": "Tool call",
  "未找到 ACP 连接信息，请从桌面端打开配对链接":
    "ACP connection info not found. Open the pairing link from the desktop app.",
  "代码": "Code",
  "复制代码": "Copy code",
  "复制消息": "Copy message",
  "复制输出": "Copy output",
  "重新生成": "Regenerate",
  "上下文用量": "Context usage",
  "{count} 条消息": "{count} messages",
  "GitHub 仓库": "GitHub repository",
  "版本发布": "Releases",
  "已复制": "Copied",
  "复制": "Copy",
  "定时计划": "Schedules",
  "扩展": "Extensions",
  "MCP 服务器": "MCP servers",
  "主题": "Theme",
  "远程配对": "Pairing",
  "关于": "About",
  "设置分类": "Settings sections",
  "关闭设置": "Close settings",
  "数据目录：%LOCALAPPDATA%\\Zoder\\goose-home":
    "Data folder: %LOCALAPPDATA%\\Zoder\\goose-home",
  "Provider Key 保存在 Windows 凭据管理器。":
    "Provider keys are stored in Windows Credential Manager.",
  "Key 变更后需要重启应用生效。": "Restart the app after changing a key.",
};

let language: Language = loadLanguage();
const listeners = new Set<() => void>();

function loadLanguage(): Language {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "en" || stored === "zh") return stored;
  } catch {
    // localStorage may be unavailable
  }
  return "zh";
}

export function getLanguage(): Language {
  return language;
}

export function setLanguage(next: Language): void {
  if (next === language) return;
  language = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage);
}

export function translate(
  text: string,
  params?: Record<string, string | number>,
  lang: Language = language,
): string {
  const template = lang === "en" ? (EN[text] ?? text) : text;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    params[key] !== undefined ? String(params[key]) : match,
  );
}

export function useT() {
  const lang = useLanguage();
  return (text: string, params?: Record<string, string | number>) =>
    translate(text, params, lang);
}
