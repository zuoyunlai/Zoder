# goose fork patches

本目录保存针对 `aaif-goose/goose` tag `v1.61.1`（commit `66a0e6c`）的补丁。

## 使用

```powershell
powershell -File scripts/build-goose.ps1
```

脚本会：

1. 确保 `.build/goose` 存在并重置到 tag；
2. 按文件名顺序应用本目录的 `*.patch`；
3. 用 `RUSTUP_TOOLCHAIN=stable` 构建 `goose-cli`；
4. 原子替换桌面端 sidecar。

只应用补丁、不构建：

```powershell
powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy
```

## 添加补丁

1. 在 `.build/goose` 中修改代码；
2. `git -C .build/goose diff > patches/goose/000N-name.patch`；
3. 在干净 tag 上验证脚本可重复应用；
4. 提交补丁文件，不要提交 `.build/goose`。

补丁必须保持上游 Apache-2.0 许可与版权声明；不要引入与发行版品牌相关的内容。

## 0006 命令级审批

`0006-command-policy.patch` 在 `PermissionInspector` 之前执行命令前缀策略。

规则文件：
- 用户级：`%APPDATA%\Block\goose\config\command_rules.yaml`
- 项目级：`<workspace>\.rustcode\command_rules.yaml`

项目级规则只能收紧（`prompt`/`forbidden`），不能放行；`allow` 请写在用户级规则。

决策：`allow` / `prompt` / `forbidden`；最严格者优先。内置规则覆盖破坏性命令、shell/解释器，以及会直接执行任意代码的入口（`iex`、`Start-Process`、`git -c`、`npx` 等），是用户 `allow` 不能覆盖的硬底线。`auto` 模式下 `prompt` 规则转为拒绝（该模式没有审批界面）。

“始终允许”不学习 shell/解释器前缀；对受内置 `prompt` 覆盖的命令也不学习 `allow` 前缀。显式 `prompt`/`forbidden` 规则优先于学习到的 `allow`。“始终拒绝”会记住命令的前 3 个 token（含参数）。`2>&1`/`1>&2` 等流合并不会让 `allow` 降级；写入文件的重定向仍会要求审批。

