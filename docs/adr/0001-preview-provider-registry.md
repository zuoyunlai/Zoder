# ADR-0001：预览 provider 注册表

- 状态：已采纳
- 日期：2026-12-08
- 相关规格：`docs/specs/workspace-symbols/`（文件面板）、`docs/specs/read-only-pairing/`（浏览器侧限制）

## 背景

文件预览最初由 `FilePreview.tsx` 内的分支决定：图片、Markdown、PDF、音视频、HTML 各走一条路。每加一种类型都要同时改前端分支、Rust 命令、缓存和测试，容易出现“文件能打开但预览空白”的不一致。

预览还受 WebView 限制：不能依赖外部 CDN，不能把任意本地路径直接交给 `<img>` / `<video>`，HTML 必须隔离，且大图不能阻塞主线程。

## 决策

1. **文件类型由 Rust 判定**。`read_file_meta` 返回 `FileMeta { path, mime, kind, size, mtimeMs }`，前端只根据 `kind` 选择 provider，不再解析扩展名。
2. **前端使用注册表**。`ui/src/filePreview/registry.ts` 定义 `PreviewProvider`：
   - `id`：稳定标识，可被禁用列表过滤；
   - `kind`：它负责的 `PreviewKind`；
   - `priority`：数值越大越先匹配；
   - `canOpen(meta)`：二次判断；
   - `load(context)`：返回 `{ content?, image?, url? }`。
3. **始终有兜底**。没有 provider 匹配时返回 `binary` provider，UI 显示文件信息而不是空白。
4. **媒体与 HTML 不直接读文件**。PDF/音频/视频走 `prepare_workspace_media` 的 127.0.0.1 随机端口媒体服务；HTML 走 `{ticket}.localhost` 子域静态服务，iframe 使用 `sandbox="allow-scripts"` 且不带 same-origin。
5. **缓存有界**。前端 `PreviewCache` 以 16MB LRU 保存文本/图片/URL；Rust 侧图片缩略缓存 32MB；媒体与 HTML 不进入前端缓存，切换时显式释放。
6. **相邻预加载只做低风险类型**。`neighbors.ts` 只预取文本/图片，跳过媒体、PDF 和大于 8MB 的图片，并遵守 `AbortSignal`。

## 备选方案

- **保留单组件 switch**：类型少时简单，但每新增一种都要改渲染、加载、错误态和测试，已出现重复分支。
- **Tauri asset protocol**：需要 `http-range` feature，当前离线构建不可用；媒体拖动和 Range 行为也不如专用回环服务可控。
- **MIME 完全由前端判断**：无法复用 Rust 的图片解码、尺寸保护和路径校验。
- **直接 `<iframe src="file://...">`**：WebView2 限制和同源策略不可控，也无法限制 HTML 读取工作区外路径。

## 影响

- 新增预览类型需要同时改：`PreviewKind`、Rust `preview_kind`/读取命令、provider、`FilePreview` 分支和测试。
- provider 的 `priority` 冲突由测试和约定约束；目前同类只有一个内置 provider。
- 禁用 provider 会直接落到 `binary` 兜底，不会静默失败。
- HTML/媒体服务各自只放行当前文件，切换或关闭即失效；这是有意的安全边界。

## 回滚

- 单个 provider 出问题：把它的 id 加入禁用列表，或把 `priority` 降到兜底之前。
- 整体回滚：恢复 `FilePreview.tsx` 的旧分支并停止调用注册表；Rust 侧的 `FileMeta` 与命令可以保留。
- 媒体/HTML 服务不可用时保留文本与图片预览，不阻塞文件面板。

## 验证

- `ui/src/filePreview/registry.test.ts`：provider 选择、禁用、缓存与并发请求。
- `apps/desktop/src-tauri/src/workspace.rs`、`image_preview.rs`、`html_preview.rs`、`media.rs`：类型判定、缩略图、Range、子域与 CSP。
- 在真实 WebView2 中打开 HTML、PDF、音频和大于 2048px 的图片；浏览器侧只验证文本/图片。
