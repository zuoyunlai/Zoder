# RustCode

RustCode 是一个以 goose 为后端、通过 ACP 接入的桌面智能体。当前提供（M0 + M1）：

- Tauri 2 桌面壳，启动并托管 goose sidecar
- 自研 React 界面，通过 ACP WebSocket 流式聊天
- 会话列表与 `session/load` 恢复
- 工具调用卡片、权限审批（含工具参数）、模式与模型切换
- 工作区选择、懒加载项目树、只读文件预览
- 工具产生的结构化 diff 渲染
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

开发时可设置 `RUSTCODE_WORKSPACE` 指定默认工作区（否则为主目录）：

```powershell
$env:RUSTCODE_WORKSPACE='G:\rustcode'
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
- 选择工作区后，左侧“文件”标签能展开项目树并预览文本文件；
- 让 goose 列目录或读文件，出现工具卡片；
- 切到 `approve` 模式，工具调用弹出审批并显示参数；
- 关闭应用后端口释放，`goose.exe` 子进程退出；
- 浏览器打开配对链接，能看到同一会话。

## 已知限制（M1）

- diff 仅在 goose 通过 ACP 返回 `diff` 内容时渲染，纯文本工具输出按文本显示；
- 项目树与文件预览只读，编辑仍由 goose 完成；
- 项目树仅桌面端可用；浏览器模式只能聊天与看会话；
- 生成中不能切换工作区；
- 不读取 `CLAUDE.md`，不执行 Claude hooks；
- API Key 保存后需要重启应用；
- 浏览器配对仅支持开发/预览模式，生产配对在 M4；
- 打包签名、自动更新、品牌化尚未完成。

## 目录

```
apps/desktop/        Tauri 壳、sidecar、密钥
ui/                  React 界面、ACP 客户端、主题
docs/                设计与实施计划
```
