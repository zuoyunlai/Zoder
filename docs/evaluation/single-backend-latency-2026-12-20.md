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
- 尝试用本机 `goose acp`（1.61.1）跑真实采样时 `session/new` 前即返回 `Internal error`，未产出样本（未排查 provider/认证配置）；因此 T050 仍缺真实模型同模型同网络的 before/after 对照与 ≤20% 结论。
