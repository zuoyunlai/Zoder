# Windows 代码签名

当前 NSIS 安装包未签名，Windows SmartScreen 会提示“未知发布者”。

签名需要 Authenticode 代码签名证书（OV 或 EV）。在 `apps/desktop/src-tauri/tauri.conf.json` 的 `bundle.windows` 中配置：

- `certificateThumbprint`：证书指纹（证书需已安装到当前用户或本机的证书存储）；
- 或 `signCommand`：自定义签名命令，用于 Azure Trusted Signing、HSM 等场景；
- 可选 `digestAlgorithm`、`timestampUrl`。

不要把证书私钥、密码或 PFX 提交到仓库；使用系统证书存储或环境变量注入。

签名后重新运行 `scripts/build-installer.ps1` 生成安装包。
