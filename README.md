# RustCode

RustCode 是一个以 goose 为后端、通过 ACP 接入的桌面智能体。M0 提供：

- Tauri 2 桌面壳，启动并托管 goose sidecar
- 自研 React 界面，通过 ACP WebSocket 流式聊天
- 会话列表与 `session/load` 恢复
- 工具调用卡片、权限审批、模式与模型切换
- Ztheme `cssVars` 主题导入
- 浏览器端连接同一个 ACP 端点

后端能力（模型、工具、MCP、会话存储）由 goose 提供；本项目负责界面、主题、密钥与 sidecar 生命周期。

## 依赖

- Node.js ≥ 20.19
- Rust stable（`cargo` 在 PATH 中）
- goose 1.61.1 CLI 或桌面端
- Playwright 端到端测试使用本机 Chrome（`channel: "chrome"`）

## 准备 sidecar

Tauri 构建要求 `apps/desktop/src-tauri/binaries/goose-x86_64-pc-windows-msvc.exe` 存在（已 gitignore）。任选一种：

- 把 goose 1.61.1 的 `goose.exe` 复制到该路径；
- 或开发时设置环境变量 `RUSTCODE_GOOSE_BIN` 指向 goose 可执行文件。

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

若要验证生产资源路径，先构建前端再跑 release：

```powershell
npm --prefix ui run build
cargo run --release --manifest-path apps/desktop/src-tauri/Cargo.toml
```

应用会：

1. 在 `%LOCALAPPDATA%\RustCode\goose-home` 写入隔离的 goose 配置与 DeepSeek provider；
2. 分配一个空闲端口并生成一次性令牌，启动 `goose serve`；
3. 打开 1280×800 窗口加载 `ui/dist`。

首次使用：打开“设置”，保存 DeepSeek API Key（写入 Windows 凭据管理器），重启应用后生效。

## 浏览器模式

先生成前端并启动预览服务：

```powershell
npm --prefix ui run preview -- --host 127.0.0.1 --port 5183
```

启动桌面端前设置配对链接的基址（默认 `http://localhost:5199`）：

```powershell
$env:RUSTCODE_UI_URL='http://localhost:5183'
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml
```

在桌面端“设置”里点击“获取浏览器配对链接”，在浏览器打开该链接即可连接同一个 ACP 端点。

## 测试

```powershell
npm --prefix ui test -- --run
npm --prefix ui run test:e2e
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

端到端测试使用 `ui/e2e/fake-agent.mjs`（端口 4399）和 `vite preview`（端口 5183），不依赖真实 API Key。

## 真实 goose 验收清单

- 多轮中文聊天，流式渲染正常；
- 让 goose 列目录或读文件，出现工具卡片；
- 切到 `approve` 模式，工具调用弹出审批；
- 关闭应用后端口释放，`goose.exe` 子进程退出；
- 浏览器打开配对链接，能看到同一会话。

## 已知限制（M0）

- 不做 diff 预览、工作区选择器、品牌化与打包签名；
- 不读取 `CLAUDE.md`，不执行 Claude hooks；
- API Key 保存后需要重启应用；
- 浏览器配对仅支持开发/预览模式，生产配对在 M4；
- 界面暂不渲染思考内容之外的高级富文本。

## 目录

```
apps/desktop/        Tauri 壳、sidecar、密钥
ui/                  React 界面、ACP 客户端、主题
docs/                设计与实施计划
```
