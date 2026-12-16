# 引擎设置改用 BackendState（2026-12-10）

- 改动：`apps/desktop/src-tauri/src/engine_settings.rs` 里 `config_dir`/`config_path` 与 `read_engine_settings`/`save_engine_setting`/`list_prompts`/`save_prompt`/`reset_prompt` 等命令的 state 参数类型从 `GooseState` 改为 `BackendState`（外部后端规格 T008/T009 提交 `bf0ad7b`，运行时状态改名后沿用同一份状态）。
- 模型可见性：只有 Rust 侧的状态类型名变化，没有字段、路径、默认值或写入格式的改动；`config.yaml` 的键与取值、提示词目录与内容保持不变，进入模型请求的参数集合与取值不变。
- 评测：不适用。纯类型改名，没有可观测的模型输入差异；回归由既有测试覆盖（`engine_settings` 的保存/读回往返 7 项，以及 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 全量通过；该次门禁输出落在当时 `.build/` 日志内、不入库，此处不引用具体用例数以免无出处）。
- 结论：保留。
