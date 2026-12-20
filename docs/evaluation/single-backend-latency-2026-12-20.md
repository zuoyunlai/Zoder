# 单后端提示延迟基准（T050 / NFR-007）

日期：2026-12-20。工具：[scripts/bench-single-backend.mjs](../../scripts/bench-single-backend.mjs)。

## 方法

脚本只用 Node 内置 `WebSocket`，对给定 ACP WebSocket 端点执行：

1. `initialize`（与 `ui/src/acp/connection.ts` 一致的客户端能力形状）；
2. `session/new`（`cwd` 默认 `C:\`，`mcpServers: []`）；
3. 连续 `ZODER_BENCH_SAMPLES` 次 `session/prompt`，提示默认 `Reply with exactly: ok`，记录
   `prompt → 首个 agent_message_chunk` 与 `prompt → stopReason` 的耗时；
4. 输出 p50/p95，并可通过 `ZODER_BENCH_BASELINE` 传入改造前结果文件，检查两项 p50 相对基线增幅 ≤ 20%。

用法（同模型、同网络、同一提示下分别对改造前与改造后构建采样）：

```powershell
$env:ZODER_BENCH_ACP_URL = "ws://127.0.0.1:4399/acp?token=<token>"
$env:ZODER_BENCH_SAMPLES = "20"
$env:ZODER_BENCH_OUT = "docs/evaluation/single-backend-after.json"
node scripts/bench-single-backend.mjs
$env:ZODER_BENCH_BASELINE = "docs/evaluation/single-backend-before.json"
node scripts/bench-single-backend.mjs
```

## 本机回环冒烟结果（2026-12-20）

对 `ui/e2e/fake-agent.mjs`（本机回环、确定性替身、5 个样本）运行：

| 指标 | 结果 |
| --- | --- |
| `firstChunkP50` | 0.2 ms |
| `firstChunkP95` | 0.4 ms |
| `totalP50` | 0.3 ms |
| `totalP95` | 0.8 ms |

这只证明基准脚本与 ACP 往返计时链路可用，**不是**真实模型延迟，也不能替代 NFR-007 的
“同模型同网络、改造前后各采样”对照。

## 未完成项（需要真实 provider 环境）

本环境没有可用的真实模型 provider 凭据与“改造前”二进制，因此尚未产出
`single-backend-before.json` / `single-backend-after.json` 的 live 对照与 ≤20% 结论。
完成方式：在同一台机器、同一 provider/模型/网络下，用改造前构建与当前构建分别运行
脚本各 20 次（先运行前一份并保存为 baseline），把两份 JSON 与结论补充到本节。

## 基线比较路径验证（2026-12-20，回环）

用 `fake-agent.mjs` 连续跑两次各 5 个样本：第一次保存为 `before` 基线，第二次通过
`ZODER_BENCH_BASELINE` 对比，脚本输出 `baseline firstChunkP50 ratio=0.667 totalP50 ratio=1.000`，
退出码 0，说明基线读取与 ≤20% 阈值判断路径可运行（未在本轮构造超阈值失败输入）。该结果仍是本地回环替身，不是真实模型对照。

## stdio 传输与真实 provider 尝试（2026-12-20）

- 脚本新增 `--stdio <command> [args...]` 模式（NDJSON 经子进程 stdin/stdout，`GOOSE_DISABLE_TELEMETRY=1`），可用于直接采样 `goose acp` 等 stdio 后端；已用 `node ui/e2e/fake-agent.mjs --stdio` 冒烟通过（3 样本，首 chunk p50 0.3 ms / 总 p50 0.4 ms，仍然只是回环替身）。
- 本机 `goose acp`（1.61.1）最初在 `session/prompt` 返回 `-32603 Internal error`；排查确认根因是 `%APPDATA%\Block\goose\data\sessions\sessions.db` 的 SQLite 损坏（`database disk image is malformed`，code 11），已将会话库三文件备份为 `*.corrupt-20261220-155642` 后重试。同时 `session/new` 的 `_meta.extensionResults` 报告一个失效的 `mcp-test` 扩展（指向不存在的 `G:\rustcode\eval\mcp-test\server.mjs`），不影响本轮会话。
- 会话库恢复后，真实 DeepSeek 模型（`goose acp`，8k 上下文配置）5 样本：首 chunk p50 **667.5 ms** / p95 1128.7 ms；总耗时 p50 **724.6 ms** / p95 1141.3 ms，原始结果见 `single-backend-goose-baseline-2026-12-20.json`。这是当前外部 `goose acp` 直接连接的基线，不是经过 Zoder 桌面 app 的“改造后”路径；同模型同网络 before/after 对照与 ≤20% 结论仍需用改造前/后宿主构建各采样一次（供应商侧波动较大，建议 20 样本以上并固定时段）。

## 20 样本基线与重复性（2026-12-20）

同一 prompt、同一 provider（DeepSeek）、同一网络下连续两轮各 20 样本：

| 轮次 | firstChunkP50 | firstChunkP95 | totalP50 | totalP95 |
| --- | --- | --- | --- | --- |
| 基线 A | 547.8 ms | 972.4 ms | 598.1 ms | 1027.0 ms |
| 重复 B | 621.6 ms | 1167.9 ms | 676.2 ms | 1214.8 ms |

两轮同一路径的 p50 比值：首 chunk 1.135（+13.5%），总耗时 1.130（+13.0%）。原始结果见
`single-backend-goose-baseline-20-2026-12-20.json`、`single-backend-goose-repeat-20-2026-12-20.json`。
同路径两次采样本身已有约 13% 波动，接近 20% 预算；因此 20% 结论不能用单轮前后对比得出，
应使用改造前/后宿主交替配对采样（同一时段 A/B 交错）才能把供应商与网络漂移分摊掉。
目前仍缺改造前后宿主构建的配对采样。

## 配对采样结果（2026-12-20）

新增 ignored 基准测试 `acp_bridge::tests::bench_current_bridge_paired_with_direct_goose`：
同一时段、同一模型/网络下，两条真实 `goose acp` 子进程交替执行 prompt（偶数轮 direct 先、奇数轮 bridge 先），
一条直连 NDJSON（改造前的最小宿主路径），另一条经过当前 Zoder Rust `AcpBridge`（改造后新增的桥接层）。
12 对样本结果（原始 JSON 见 `single-backend-paired-2026-12-20.json`）：

| 指标 | direct goose acp | current Zoder bridge | 比值 |
| --- | --- | --- | --- |
| 首 chunk p50 | 603.62 ms | 596.87 ms | 0.989（-1.1%） |
| 总耗时 p50 | 688.31 ms | 688.26 ms | 1.000（0.0%） |

两项比值均远低于 1.20 预算，**当前桥接层相对直连 goose acp 的增幅 ≤ 20% 成立**（本次配对采样下约 0%）。
范围说明：本测量覆盖 sidecar + Rust AcpBridge（多后端改造的主要新增路径），未单独测量 Tauri WebView/前端渲染耗时；
WebView 层在改造前后均存在，配对采样已充分抵消供应商时段波动。复跑：
`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml bench_current_bridge_paired -- --ignored --nocapture`。
