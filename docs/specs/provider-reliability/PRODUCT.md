# 内置智能体后端 Fork 与模型可靠性

- ID：`provider-reliability`
- 状态：已实现
- 关联计划：`docs/superpowers/plans/2026-12-03-goose-fork-and-model-reliability.md`
- 关联任务：无

## 意图

用固定 tag 的 sidecar fork 修复 Windows 中文编码与编辑工具的 diff 缺失，并预置五家国产模型配置，让中文输出与界面里的 diff 视图真正可用。

## 目标

- Windows 上 shell 工具读取无 BOM UTF-8 中文文件时输出不乱码。
- `write` / `edit` 工具完成后，工具卡显示结构化 diff（路径、增删行）。
- 首次启动按需生成五家 provider 配置，已存在的文件不被覆盖。
- 构建脚本可从干净 tag 幂等重建 sidecar，并以原子替换避免覆盖正在运行的二进制。

## 非目标

- 工具参数自动修复、能力画像与失败降级属于计划 Phase B，本规格不声明为已交付。
- 五家模型的多模型评测矩阵不在本规格范围。
- 不预置任何 API Key；Key 仍由环境变量或凭据存储提供。

## 功能需求

- **FR-001**：Windows 上的 cmd 与 PowerShell shell 命令必须设置 UTF-8 代码页与输出编码，使无 BOM UTF-8 中文文本读取后不乱码。
- **FR-002**：`write` 工具成功写入后，工具调用结果必须包含路径、原文（新建文件为空）与新文。
- **FR-003**：`edit` 工具成功编辑后，工具调用结果必须包含路径、原文与新文；失败写入不得产生 diff 数据。
- **FR-004**：ACP 工具调用更新必须把上述结构化字段转换为客户端可渲染的 diff 内容块。
- **FR-005**：首次启动时必须按需写入五家 provider 配置文件；文件已存在时不得覆盖用户修改。内置 DeepSeek 预设必须列出当前可用模型 `deepseek-flash` 与 `deepseek-v4-pro`，上下文上限均为 1,048,576 tokens。
- **FR-006**：默认 provider 配置必须继续指向 DeepSeek，默认模型为 `deepseek-flash`，DeepSeek 会话保持可对话。
- **FR-007**：界面内置模型元数据必须为 `deepseek-flash` 与 `deepseek-v4-pro` 提供 1,048,576 tokens 上下文上限与 DeepSeek 家族徽标，用于模型设置页的上下文上限自动填充；用户手动填写的值不得被覆盖。
- **NFR-001**：sidecar 构建脚本必须从 pinned tag 重置、按文件名顺序应用补丁、构建并原子替换；重复执行结果一致。
- **NFR-002**：补丁必须能在 pristine tag 上按顺序应用；不得提交上游源码或构建产物。

## 验收标准

- **AC-001**（FR-001）：在 Windows 上由 shell 工具执行 `Get-Content` 读取无 BOM UTF-8 中文文件，输出与文件内容一致、无乱码。
- **AC-002**（FR-001）：cmd 命令参数包含 `chcp 65001`，PowerShell 命令参数包含 `Get-Content:Encoding` 预置。
- **AC-003**（FR-002）：新建文件写入后结果中的原文为空，新文为新内容。
- **AC-004**（FR-003）：编辑已有文件后原文为旧内容、新文为新内容；写入失败时结果不含 diff 字段。
- **AC-005**（FR-004）：构造带结构化 diff 的工具结果，转换后包含 ACP diff 内容块。
- **AC-006**（FR-005）：首次调用后五个 JSON 存在且名称、Key 环境变量、base URL 正确，`deepseek.json` 的模型列表含 `deepseek-flash` 与 `deepseek-v4-pro` 且 `context_limit` 均为 1048576；第二次调用不覆盖已修改文件。
- **AC-007**（FR-006）：默认 `config.yaml` 的 `GOOSE_MODEL` 为 `deepseek-flash` 且指向 DeepSeek，DeepSeek 会话可完成一轮对话。
- **AC-008**（NFR-001）：从干净 clone 重跑构建脚本成功，sidecar 版本输出与 pinned tag 一致。
- **AC-009**（NFR-002）：`scripts/check-patch-compat.ps1 -Pinned` 报告全部补丁可应用。
- **AC-010**（FR-007）：查询 `deepseek-flash` / `deepseek-v4-pro` 返回上下文上限 1048576、徽标 DS 与家族 DeepSeek；上限为空时自动填充 1048576，手动值保持不变。

## 成功标准

- **SC-001**：Phase A 的三项用户可见能力（UTF-8、diff、五家预置）各有至少 1 条自动化或人工验收记录，合计 3 项通过。
- **SC-002**：从干净 tag 连续执行 2 次补丁重建均成功。
- **SC-003**：新增运行时依赖 0 个。

## 不变量

- `.build/goose` 永不提交；仓库只保存 `patches/goose/*.patch` 与构建脚本。
- sidecar 替换必须走临时文件加原子移动，不直接覆盖正在运行的二进制。
- provider 配置文件只在缺失时写入，不覆盖用户修改。
- API Key 不写入 provider 配置、日志或会话记录。

## 假设

- 用户已提供 DeepSeek Key 时才能完成真实会话验收；否则使用本地假服务验证协议。
- 工具参数修复、能力画像与多模型评测是后续工作，未在本规格声明为已交付。
