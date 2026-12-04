# M2 Phase A 验收记录

- 日期：2026-12-04
- 分支：`feat/m2-model-reliability`
- 内置智能体后端 fork：tag `v1.61.1`（`66a0e6c`）
- 构建：`scripts/build-goose.ps1`，精简 features `acp-http,rustls-tls,system-keyring,bundled-mcp`
- 平台：Windows 11 Pro 26320

## 已验收

1. **补丁可重复应用**：`build-goose.ps1 -SkipBuild -SkipCopy` 从干净 tag 应用 `0001`、`0002` 成功。
2. **patched 构建**：release 构建 4 分 07 秒完成，sidecar `--version` 输出 `1.61.1`，`serve --help` 正常。
3. **补丁单元测试**：
   - shell 相关 17 个通过
   - edit 相关 12 个通过
   - ACP conversion 相关 37 个通过
4. **Windows UTF-8 实测**：打过补丁的内置智能体后端用 `GOOSE_SHELL=powershell` 执行 `Get-Content docs/evaluation/m1-acceptance.md -TotalCount 3`（未加 `-Encoding`），中文输出正确，无乱码。
5. **ACP diff 实测**：桌面端让内置智能体后端创建 `G:\rustcode\tmp-m2-diff.txt`，展开 write 工具卡后显示路径与 `+hello-m2`，diff 渲染链路打通。
6. **provider 预置**：隔离配置目录下生成 `deepseek.json`、`qwen.json`、`glm.json`、`kimi.json`、`doubao.json`。
7. **回归**：应用 Rust 测试 8 通过（1 ignored），前端单测 74 通过。

## 未完成 / 阻塞

- Phase B（工具参数修复补丁、能力画像与失败降级、五家模型固定任务集）尚未开始；Qwen/GLM/Kimi/豆包 Key 未配置，多模型验收无法进行。
- 精简 features 关闭了本地推理、语音、AWS/云厂商、code-mode、tree-sitter 等能力；如需这些能力需安装 libclang 并恢复默认 features。
- 构建依赖 git 依赖 `cudaforge`；首次构建需联网抓取，且需 `CARGO_NET_GIT_FETCH_WITH_CLI=true`。

## 结论

Phase A 完成：内置智能体后端 fork 可复现构建，Windows 中文编码与真实 diff 输出均已修复，五家 provider 配置已预置。下一阶段进入 Phase B 的可靠性层与多模型评测。
