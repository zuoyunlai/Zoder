# 引擎设置原子写入（2026-12-10）

- 改动：`apps/desktop/src-tauri/src/engine_settings.rs` 的 `save_prompt` 与 `save_cached` 改用 `fsutil::atomic_write`（临时文件 + 重命名），避免写入中断留下半截 JSON。
- 模型可见性：写入路径、文件名与内容格式不变；读取、默认值、进入模型请求的参数均未改动。属于纯持久化可靠性修复。
- 评测：不适用。没有改变模型输入，缺少可观测的行为差异；用 Rust 测试覆盖设置保存 / 读回往返（`engine_settings` 7 项）。
- 结论：保留。
