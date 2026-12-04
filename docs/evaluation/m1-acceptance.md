# M1 验收记录

- 日期：2026-12-03
- 应用：RustCode（M1，分支 `feat/m1-coding-experience`）
- 平台：Windows 11 Pro 26320
- 工作区：`G:\rustcode`
- 模型：DeepSeek `deepseek-chat`

## 实测步骤与结果

1. **工作区**：启动时设置 `RUSTCODE_WORKSPACE=G:\rustcode`，顶部显示 `rustcode 选择项目`，状态“就绪”。
2. **项目树**：切到“文件”标签，根目录列出 `.git`、`.remember`、`.worktrees`、`apps`、`docs`、`eval`、`node_modules`、`ui`、`.gitignore`、`package.json`、`README.md`；目录可展开，文件可点击。
3. **文件预览**：点击 `README.md`，右侧面板显示只读内容与“关闭”按钮。
4. **真实编码任务**：新建会话，发送“读取 README.md 前 5 行并总结，创建 `tmp-m1-check.txt` 写入 `hello-m1`，再用 shell 确认”。
   - 工具卡片依次出现：shell（读取）、write（创建文件）、shell（确认内容），状态均为“已完成”。
   - 助手总结与三条结果正确；`tmp-m1-check.txt` 内容为 `hello-m1`，验收后已删除。
5. **diff 渲染**：本次真实任务中内置智能体后端的 `write` 工具没有通过 ACP 返回 `diff` 内容，因此界面按文本输出显示。客户端对 `diff` 内容的渲染已由 Playwright 假 agent 用例覆盖（`src/a.ts`、`+b` 可见）。

## 结论与遗留

- M1 的“选择项目 → 浏览/预览 → 读→写→shell 验证”闭环成立。
- **真实 diff 预览依赖内置智能体后端回传 `diff` 内容**：当前内置智能体后端 1.61.1 的 write 工具未回传，M1 只能展示结构化文本；建议在 M2 的内置智能体后端 fork 补丁中为编辑类工具补充 ACP diff 输出。
- 审批详情的参数展示由组件测试与 E2E 覆盖；本次真实验收未重复走 approve 模式的危险命令。
- 项目树会显示 `.git` 与 `node_modules`，M2 可考虑默认折叠或过滤。
