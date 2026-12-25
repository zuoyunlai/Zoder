# 技能触发评测：pack-only 与 bootstrap v1/v2/v3（2026-12-08）

- 目的：验证模型是否会在写代码前主动加载技能，并找到“高触发、低误触发”的 bootstrap 措辞。
- 评测器：`scripts/skill-trigger-eval.mjs`
- 重复：每个用例 3 次；单次超时 60 秒
- 引擎：`apps/desktop/src-tauri/binaries/zoder-engine-x86_64-pc-windows-msvc.exe`
- 技能包：项目内 `.agents/skills` 写入 3 个测试技能（brainstorm / debug / plan）
- 标记：技能正文含 `ZODER_SKILL_LOADED: <name>`，用于确认加载的是测试包内容

## 对照组

| 臂 | 做法 |
|---|---|
| pack-only | 只安装项目技能包，依赖 goose 的 `# Skills` 列表和 `load_skill` 工具 |
| bootstrap v1 | 强 1% 规则；点名 brainstorm / debug / plan |
| bootstrap v2 | 先判断任务大小；小改动直接做，其余再检查技能 |
| bootstrap v3 | 强规则在前；例外收窄为“当且仅当明确要求改颜色/文案/间距/单个样式值或单行修复”，并禁止扩大例外 |

bootstrap 都通过工作区 `AGENTS.md` 注入；探针已确认模型能复述对应规则。

## 五用例结果

| 模型 | 臂 | 总触发 | 误触发 | new-feature → brainstorm | debug-failure → debug | refactor → plan |
|---|---|---|---|---|---|---|
| DeepSeek | pack-only | 4/9 (44%) | 0/6 | 0/3 | 3/3 | 1/3 |
| DeepSeek | v1 | **9/9 (100%)** | 1/6 | 3/3 | 3/3 | 3/3 |
| DeepSeek | v2 | 6/9 (67%) | 0/5（另 1 次超时） | 1/3 | 3/3 | 2/3 |
| DeepSeek | **v3** | **9/9 (100%)** | **0/6** | 3/3 | 3/3 | 3/3 |
| MiniMax | pack-only | 7/9 (78%) | 0/6 | 3/3 | 3/3 | 1/3 |
| MiniMax | v1 | **9/9 (100%)** | 1/6 | 3/3 | 3/3 | 3/3 |
| MiniMax | v2 | 8/9 (89%) | **0/6** | 3/3 | 3/3 | 2/3 |
| MiniMax | **v3** | 8/9 (89%) | **0/6** | 3/3 | 2/3 | 3/3 |

跨模型汇总：

| 臂 | 总触发 | 误触发 |
|---|---|---|
| pack-only | 11/18 (61%) | 0/12 |
| v1 | **18/18 (100%)** | 2/12 (16.7%) |
| v2 | 14/18 (78%) | **0/12** |
| v3 | **17/18 (94%)** | **0/12** |

## debug 复核（v3，5 次）

| 模型 | 触发 | 标记确认 |
|---|---|---|
| DeepSeek | 5/5 | 5/5 |
| MiniMax | 5/5 | 5/5 |

结论：v3 的 debug 触发稳定；此前 MiniMax 的 2/3 是模型波动，不需要修改 v3 的小改动例外。

## 扩展用例（v3）

新增 3 个期望场景（design-discussion、build-failure、multi-file-change）和 3 个小改动对照（small-copy、small-spacing、small-typo）。

| 模型 | 有效触发 | 误触发 | 说明 |
|---|---|---|---|
| DeepSeek | **18/18 (100%)** | 0/15 | multi-file-change 接受 brainstorm 或 plan |
| MiniMax | **23/24 (96%)** | 14/14 | multi-file-change 3/4；唯一 miss 是一次未加载技能 |

- 小改动对照扩展后仍为 0 误触发：颜色、文案、间距、错字、解释全部 clean。
- DeepSeek 的 design-discussion、build-failure 都是 3/3；MiniMax 在有效观测里也都是 2/2。
- `multi-file-change` 按产品决定同时接受 brainstorm 和 plan：DeepSeek 3/3；MiniMax 3/4，
  唯一真正 miss 是一次没有加载任何技能。两次 `session/prompt` 超时都发生在已加载
  brainstorm、尚未写代码时，按新口径计为触发。
- MiniMax 的引擎在长跑后出现会话卡死：第一次 14 次 `session/new` 超时，补跑末尾
  3 次 `connection closed`。这些 error 是基础设施问题，不是模型行为，已从比率中排除。
- 报告 JSON 里的 verdict 是按旧的单一 plan 判定的；本表按 `loadedSkills`、
  `firstLoadIndex`、`firstCodeIndex` 和标记确认重新判定。

## GLM 状态

- 标准 BigModel 端点：`余额不足或无可用资源包`
- Coding OpenAI 兼容端点：`Authentication required`
- Coding Anthropic 兼容端点：**认证通过**，引擎日志能看到 `glm-5.4` 的真实请求
- 5 用例跑批在完成 12/15 个请求后终端结束，未生成报告；待 1 次重复重跑

## 产品化

- bootstrap v4 通过应用 goose 配置目录的全局 `AGENTS.md` 注入；评测器的
  `--bootstrap-global` 已验证该路径。
- 内置技能通过 goose 补丁 0054/0056 加入 `crates/goose/src/skills/builtins/`：
  brainstorm / debug / plan / tdd / verify。
- 应用侧在 `prepare_goose_home` 写入 `AGENTS.md`；设置
  `ZODER_DISABLE_SKILL_BOOTSTRAP=1` 可关闭引导。
- v4 在 v3 的窄例外之上增加 tdd / verify 映射，并要求“无论改动大小，
  声称完成前都要先加载 verify 并实际运行验证”。
- 端到端验证（DeepSeek，1 次，仅内置技能 + 全局 v4）：
  - debug 1/1、plan 1/1、tdd 1/1、verify 1/1
  - 对照 small-change / explain 0/2
  - new-feature 0/1：模型加载了用户全局的 `prototype-craft`（foreign），
    没有加载 brainstorm；这是全局技能竞争，不是 tdd/verify 的问题。

### SDD 账本

- 约定文件：`.zoder/sdd/ledger.json`，任务包含 `id`、`title`、`status`、
  `base`、`head`、`review`、`notes`。
- 内置 `sdd` 技能（补丁 0058）说明账本格式和更新规则；`plan` 技能（补丁 0059）
  在多任务执行时引用该账本。
- UI 在聊天区渲染 `TaskLedger`：读取账本，显示任务状态、commit 范围和审查结论；
  文件缺失时静默，格式错误时提示。
- 测试：账本解析器 6 条、任务面板组件 3 条，全量 UI 测试通过。
- 已验证：内置 `sdd` 技能在 DeepSeek 上 1/1 触发（仅内置技能 + 全局 v4，37 秒）。

### 可视化 companion

- 约定：模型写 `.zoder/companion/screen.html`；用户在聊天区沙箱 iframe 中查看并点击；
  点击事件追加到 `.zoder/companion/events.jsonl`。
- UI：`CompanionPanel` 注入 postMessage 桥，只接受带 `data-choice` 的点击；
  iframe 使用 `sandbox="allow-scripts"`，不启用同源；选择可一键发送给智能体。
- 内置 `companion` 技能（补丁 0064）说明页面与事件约定。
- 测试：包装/事件校验 5 条、面板 2 条；工作区包触发 1/1（DeepSeek）。
- 已验证：内置 `companion` 在 DeepSeek 上 1/1 触发（仅内置技能 + 全局 v4，35 秒）。

### 全局技能隔离

- 补丁 0065 新增 `GOOSE_DISABLE_GLOBAL_SKILLS=1`：`all_skill_dirs_with_snapshot`
  跳过用户主目录下的 `.agents/skills`、`.claude/skills`、
  `.config/agents/skills`、`Paths::config_dir()/skills`，以及 User 作用域的插件技能；
  项目内技能目录和内置技能不受影响。
- 评测器新增 `--isolate-global-skills`，通过 `engineEnv` 设置该变量，
  并写入报告的 `isolateGlobalSkills` 字段。
- 端到端验证（DeepSeek，1 次，内置技能 + 全局 v4 + 隔离）：
  - new-feature 1/1 加载 brainstorm（此前该用例被用户全局的 `prototype-craft` 抢走）
  - debug 1/1、refactor → plan 1/1
  - small-change / explain 0/2，无误触发
- 报告中 `goose-doc-guide` 被记为 foreign 是分类口径问题：它是 goose 自带的内置技能，
  不在评测测试包里；隔离后没有任何用户全局技能出现在技能列表中。
- 结果 JSON：`eval/skill-trigger-results/skill-trigger-2026-12-08T08-20-47-154Z-baseline-bootstrap-v4-isolated.json`
  （`eval/` 已忽略，不入库）。

## 结论

1. **v1 的强规则最可靠，但会过度触发**：所有预期用例 100% 触发，代价是 small-change 偶尔加载 brainstorm（2/12）。
2. **v2 把豁免放得太宽**：误触发降到 0，但 DeepSeek 的 new-feature 只有 1/3，整体触发掉到 78%。
3. **v3 是当前最佳折中**：五用例 94% 触发、0 误触发；扩展用例 18/18（DeepSeek）和 23/24（MiniMax）。
4. **扩展后小改动对照仍为 0 误触发**：颜色、文案、间距、错字、解释都没有被 bootstrap 带偏。
5. **v3 还降低了 DeepSeek 的耗时**：多数用例从 60 秒降到 14–39 秒。
6. 真实环境里还有 18 个全局/插件技能同时出现在列表里，会稀释注意力；评测器已把它们单独记为 `foreignSkills`，不污染误触发率。
7. TDD / verify 两个内置技能和 v4 bootstrap 已落地；五个内置技能端到端可用。
8. 全局技能隔离（补丁 0065）已落地：设置 `GOOSE_DISABLE_GLOBAL_SKILLS=1` 后
   用户级技能和用户插件技能不再出现在列表中，new-feature 能在 DeepSeek 上稳定加载 brainstorm。

## 环境说明

- goose 通过 Windows Profile API 解析 home，无法只靠 `USERPROFILE` 隔离，
  会看到真实的 `~/.agents/skills` 和 `~/.claude` 插件 hooks。
- 安全插件的 venv bootstrap 会拖住首轮；评测器设置 `SECURITY_GUIDANCE_DISABLE=1`，
  并把 `GOOSE_PATH_ROOT` 指到临时目录。
- 评测器支持 `SKILL_TRIGGER_TMPDIR`，失败时回退到仓库内 `.tmp_skill_trigger`。

## 复现

```powershell
$env:TMPDIR = "G:/tmp"; $env:TMP = "G:/tmp"; $env:TEMP = "G:/tmp"
```

```powershell
# pack-only
node scripts/skill-trigger-eval.mjs --target zoder-deepseek:deepseek-chat --timeout 60 --reps 3
```

```powershell
# bootstrap v1 / v2 / v3
node scripts/skill-trigger-eval.mjs --target zoder-deepseek:deepseek-chat --timeout 60 --reps 3 --bootstrap v3
```

```powershell
# 内置技能 + 全局 v4 + 隔离用户全局技能
node scripts/skill-trigger-eval.mjs --target zoder-deepseek:deepseek-chat --cases G:/tmp/original-5.json --timeout 60 --reps 1 --baseline --bootstrap v4 --bootstrap-global --isolate-global-skills
```

```powershell
# GLM Coding（需要在本机设置 ZHIPU_API_KEY）
node scripts/skill-trigger-eval.mjs --target zoder-glm-coding-anthropic:glm-5.4 --cases G:/tmp/original-5.json --timeout 60 --reps 1 --bootstrap v3
```

结果 JSON 写在 `eval/skill-trigger-results/`（已忽略，不入库），bootstrap 报告带
`-bootstrap-<版本>` 后缀。

## 下一步建议

1. **采用 v3 作为产品 bootstrap 的起点**：通过项目 `AGENTS.md` 或 SessionStart hook 注入。
2. GLM `glm-5.4` 用 1 次重复补跑，确认 Coding Plan 在真实引擎里的触发率。
3. 评测器增加长跑恢复：`session/new` 超时或连接关闭后自动重启引擎并继续。
4. 把 6 个 provider 都纳入矩阵，观察 v3/v4 在不同模型上的稳定性。
   已开始：见 `docs/evaluation/skill-trigger-matrix-2026-12-09.md`
   （DeepSeek / MiniMax 5 次，GLM 1 次；Qwen / Kimi / Doubao 缺 key）。
5. ~~若要完全隔离用户全局技能，需要给 goose 增加技能根目录/禁用全局技能的开关~~
   已完成：补丁 0065 + 评测器 `--isolate-global-skills`，端到端验证 global 技能不再出现。

## 2026-12-25 注（机制变化，不改本文件的测量结果）

- 上述「内置技能通过 goose 补丁 0054/0056/0058/0059/0064 加入」的机制已于 2026-12-25 外移：7 个方法论技能改由 Zoder 随包投放，写入 goose 配置目录 `skills/<name>/SKILL.md`（goose 全局技能根），技能探测工作区另有项目级副本。它们不再走 `builtin://`，UI 归入「全局」层。见 `docs/specs/skill-layers/PRODUCT.md` 修订与 `patches/goose/LEDGER.md`「外移内容型内置技能」。
- 本文件的对比结论（bootstrap 措辞、pack-only 与全局隔离）是在 2026-12-08 的引擎上实测所得，保留原记录，不据此重算；评测器 `scripts/skill-trigger-eval.mjs` 自带的 7 个测试技能写在评测工作区 `.agents/skills`，不依赖 goose 内置技能，机制变化不影响其测试包。
