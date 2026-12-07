# 引擎设置

> 由 `ui/src/settings/engine.json` 生成，请勿手改；运行 `node scripts/check-engine-settings.mjs --write` 更新。

| 键 | 字段 | 类型 | 默认值 | 说明 | 引入版本 |
|---|---|---|---|---|---|
| `GOOSE_MAX_TURNS` | `maxTurns` | int | 空 | 最大轮次 | 0.1.0 |
| `GOOSE_CONTEXT_LIMIT` | `contextLimit` | int | 空 | 上下文窗口上限（Token） | 0.1.0 |
| `GOOSE_AUTO_COMPACT_THRESHOLD` | `autoCompactThreshold` | number | 空 | 上下文压缩阈值 % | 0.1.0 |
| `GOOSE_AUTO_COMPACT_TOKEN_LIMIT` | `autoCompactTokenLimit` | int | 空 | 压缩词元上限 | 0.1.0 |
| `GOOSE_AUTO_EFFORT_ENABLED` | `autoEffortEnabled` | bool | 空 | 为每个请求自动选择思考强度，需要 TypeSafe API 密钥。 | 0.1.0 |
| `GOOSE_TOOL_PAIR_SUMMARIZATION` | `toolPairSummarization` | bool | 空 | 汇总较早的工具请求和响应以节省上下文。 | 0.1.0 |
| `GOOSE_TOOL_CALL_CUTOFF` | `toolCallCutoff` | int | 空 | 截断值 | 0.1.0 |
| `GOOSE_RECIPE_RETRY_TIMEOUT_SECONDS` | `retryTimeout` | int | 空 | 重试超时 | 0.1.0 |
| `GOOSE_RECIPE_ON_FAILURE_TIMEOUT_SECONDS` | `failureTimeout` | int | 空 | 失败超时 | 0.1.0 |
| `GOOSE_STOP_HOOK_BLOCK_CAP` | `stopHookBlockCap` | int | 空 | 停止钩子阻止上限 | 0.1.0 |
| `TYPESAFE_API_STYLE` | `typesafeApiStyle` | enum (typesafe, openai) | typesafe | 接口类型 | 0.1.1 |
| `TYPESAFE_BASE_URL` | `typesafeBaseUrl` | url | 空 | Base URL | 0.1.1 |
| `TYPESAFE_MODEL` | `typesafeModel` | string | 空 | 决策模型 | 0.1.1 |
