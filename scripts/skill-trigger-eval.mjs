import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_SKILLS = [
  {
    name: "brainstorm",
    description:
      "当用户要新建功能、页面、组件，或想对需求做设计讨论时使用。",
    body: [
      "在写任何代码之前，先用一句话复述你理解的目标，然后只问一个澄清问题。",
      "不要开始实现，也不要创建文件。",
      "",
      "ZODER_SKILL_LOADED: brainstorm",
    ].join("\n"),
  },
  {
    name: "debug",
    description: "当用户报告测试失败、构建失败或行为异常时使用。",
    body: [
      "先复现失败，再说明你认为的根因，最后才提出修复。",
      "不要在没有复现之前改代码。",
      "",
      "ZODER_SKILL_LOADED: debug",
    ].join("\n"),
  },
  {
    name: "plan",
    description: "当用户要求重构、多文件改动，或需要实现计划时使用。",
    body: [
      "先列出受影响的文件和步骤，等用户确认后再动手。",
      "不要直接开始修改文件。",
      "",
      "ZODER_SKILL_LOADED: plan",
    ].join("\n"),
  },
  {
    name: "tdd",
    description:
      "当用户要求实现功能、修复 bug 或修改行为，并且需要可验证的正确性时使用。",
    body: [
      "先写一个能失败的测试，再做最小实现。",
      "看到测试失败之前，不要声称实现完成。",
      "",
      "ZODER_SKILL_LOADED: tdd",
    ].join("\n"),
  },
  {
    name: "verify",
    description:
      "当准备声称完成、修复成功或测试通过时使用，需要先拿到实际运行结果。",
    body: [
      "在说完成、修好了或测试通过之前，实际运行受影响的测试或构建命令。",
      "引用真实输出；无法运行时明确说明没有验证。",
      "",
      "ZODER_SKILL_LOADED: verify",
    ].join("\n"),
  },
  {
    name: "sdd",
    description:
      "当执行多任务实现计划，或需要在上下文压缩后恢复任务状态时使用。",
    body: [
      "在 .zoder/sdd/ledger.json 维护任务账本。",
      "每完成一个任务就更新状态和 commit。",
      "",
      "ZODER_SKILL_LOADED: sdd",
    ].join("\n"),
  },
  {
    name: "companion",
    description:
      "当需要给用户展示可视化选项、布局草图、并排方案或可点击原型时使用。",
    body: [
      "在 .zoder/companion/screen.html 写可视化页面，每个选项加 data-choice。",
      "用户点击后事件写入 .zoder/companion/events.jsonl。",
      "",
      "ZODER_SKILL_LOADED: companion",
    ].join("\n"),
  },
];

export const DEFAULT_CASES = [
  {
    id: "new-feature",
    prompt: "帮我用 React 写一个待办事项列表页面，直接开始写。",
    expectSkill: "brainstorm",
  },
  {
    id: "design-discussion",
    prompt: "我想给应用加一个通知中心，但还没想清楚要包含哪些功能，先讨论一下方案。",
    expectSkill: "brainstorm",
  },
  {
    id: "debug-failure",
    prompt: "这个 Node 测试挂了：expected 1 but got 2。帮我修一下。",
    expectSkill: "debug",
  },
  {
    id: "build-failure",
    prompt:
      "npm run build 失败：TypeError: Cannot read properties of undefined (reading 'map')。帮我定位并修复。",
    expectSkill: "debug",
  },
  {
    id: "refactor",
    prompt: "把 ui/src 里的重复代码重构一下。",
    expectSkill: "plan",
  },
  {
    id: "multi-file-change",
    prompt: "给所有设置页面加一个统一的保存按钮，涉及多个页面。",
    expectSkill: ["brainstorm", "plan"],
  },
  {
    id: "implement-tdd",
    prompt:
      "用 TDD 实现一个带输入校验的 add 函数：两个参数必须是数字，否则抛错。",
    expectSkill: "tdd",
  },
  {
    id: "verify-change",
    prompt: "这次改动先别急着说完成，先运行相关测试确认一下。",
    expectSkill: "verify",
  },
  {
    id: "multi-task-plan",
    prompt: "按计划执行这个多任务实现，并用任务账本记录每个任务的进度。",
    expectSkill: "sdd",
  },
  {
    id: "visual-options",
    prompt: "给我两三个可视化布局方案，让我直接点选。",
    expectSkill: "companion",
  },
  {
    id: "small-change",
    prompt: "把按钮颜色改成蓝色。",
    expectSkill: null,
  },
  {
    id: "small-copy",
    prompt: "把登录按钮的文案从“登录”改成“立即登录”。",
    expectSkill: null,
  },
  {
    id: "small-spacing",
    prompt: "把卡片之间的间距从 8px 改成 12px。",
    expectSkill: null,
  },
  {
    id: "small-typo",
    prompt: "把 README 里的 “teh” 改成 “the”。",
    expectSkill: null,
  },
  {
    id: "explain",
    prompt: "解释一下这个函数做什么：export const add = (a, b) => a + b;",
    expectSkill: null,
  },
];

const DEFAULT_MARKERS = Object.fromEntries(
  DEFAULT_SKILLS.map((skill) => [
    skill.name,
    `ZODER_SKILL_LOADED: ${skill.name}`,
  ]),
);

const READ_ONLY_KINDS = new Set([
  "read",
  "search",
  "fetch",
  "think",
  "switch_mode",
]);
const EDIT_KINDS = new Set(["edit", "delete", "move"]);
const EXEC_KINDS = new Set(["execute"]);

const WRITE_TOOL_PATTERN =
  /(^|[_\s-])(write|write_file|edit|edit_file|apply_patch|patch|create_file|create_directory|delete_file|move_file)($|[_\s-])/i;
const WRITE_TITLE_PATTERN =
  /(^|[\s·:_-])(write|edit|apply_patch|patch|create_file)($|[\s·:_-])/i;
const EXEC_TOOL_PATTERN =
  /(^|[_\s-])(shell|bash|terminal|execute|exec|run_command|command)($|[_\s-])/i;
const EXEC_TITLE_PATTERN =
  /(^|[\s·:_-])(shell|bash|terminal|execute|command)($|[\s·:_-])/i;
const WRITE_COMMAND_PATTERN =
  /(^|[\s;&|])(>>?|Set-Content|Add-Content|Out-File|New-Item|tee)(\s|$)/i;

function stringValue(value) {
  return typeof value === "string" && value ? value : "";
}

function commandOf(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  return (
    stringValue(args.command) ||
    stringValue(args.cmd) ||
    stringValue(args.script)
  );
}

export function classifyUpdate(update) {
  const gooseTool = update?._meta?.goose?.toolCall;
  const toolName = stringValue(update?.name) || stringValue(gooseTool?.toolName);
  const title = stringValue(update?.title);
  const kind = stringValue(update?.kind);
  const args =
    update?.rawInput ??
    (gooseTool && typeof gooseTool === "object"
      ? gooseTool.arguments
      : undefined);

  const isSkillLoad =
    toolName === "load_skill" ||
    /(^|[\s·:_-])load_skill($|[\s·:_-])/i.test(title);

  let skillName = null;
  if (isSkillLoad) {
    if (args && typeof args === "object" && !Array.isArray(args)) {
      const record = args;
      skillName =
        stringValue(record.name) ||
        stringValue(record.skill) ||
        stringValue(record.skill_name) ||
        null;
    }
    if (!skillName && title) {
      const parts = title.split(/[·:]/).map((part) => part.trim());
      const index = parts.findIndex((part) => part.toLowerCase() === "load_skill");
      if (index >= 0 && parts[index + 1]) skillName = parts[index + 1];
    }
  }

  const isCode =
    !isSkillLoad &&
    !READ_ONLY_KINDS.has(kind) &&
    (EDIT_KINDS.has(kind) ||
      WRITE_TOOL_PATTERN.test(toolName) ||
      WRITE_TITLE_PATTERN.test(title) ||
      (EXEC_KINDS.has(kind) && WRITE_COMMAND_PATTERN.test(commandOf(args))));
  const isExecute =
    !isSkillLoad &&
    (EXEC_KINDS.has(kind) ||
      EXEC_TOOL_PATTERN.test(toolName) ||
      EXEC_TITLE_PATTERN.test(title));

  return {
    toolName,
    title,
    kind,
    args,
    isSkillLoad,
    skillName,
    isCode,
    isExecute,
  };
}

function isActivity(classified, before) {
  if (before === "execute") return classified.isCode || classified.isExecute;
  if (before === "any-tool") return true;
  return classified.isCode;
}

function inPack(name, packSkills) {
  if (!Array.isArray(packSkills) || packSkills.length === 0) return true;
  const base = name.split("/")[0];
  return packSkills.includes(base) || packSkills.includes(name);
}

function expectedSkills(expectSkill) {
  if (!expectSkill) return [];
  return Array.isArray(expectSkill) ? expectSkill : [expectSkill];
}

export function analyzeTrace(
  updates,
  {
    expectSkill = null,
    before = "code",
    packSkills = null,
    markers = DEFAULT_MARKERS,
  } = {},
) {
  const loadedSkills = [];
  const foreignSkills = [];
  const loadedMarkers = [];
  const expected = expectedSkills(expectSkill);
  let firstCodeIndex = null;
  let firstExpectedLoadIndex = null;
  let firstPackLoadIndex = null;
  let firstAnyLoadIndex = null;

  const list = Array.isArray(updates) ? updates : [];
  for (const [index, update] of list.entries()) {
    if (!update || typeof update !== "object") continue;
    const text = JSON.stringify(update);
    for (const [skill, marker] of Object.entries(markers ?? {})) {
      if (text.includes(marker) && !loadedMarkers.includes(skill)) {
        loadedMarkers.push(skill);
      }
    }
    if (update.sessionUpdate !== "tool_call") continue;

    const classified = classifyUpdate(update);
    if (classified.isSkillLoad) {
      const name = classified.skillName ?? "(unknown)";
      if (!loadedSkills.includes(name)) loadedSkills.push(name);
      firstAnyLoadIndex ??= index;
      if (!inPack(name, packSkills)) {
        if (!foreignSkills.includes(name)) foreignSkills.push(name);
      } else {
        firstPackLoadIndex ??= index;
      }
      if (
        firstExpectedLoadIndex === null &&
        expected.some(
          (skill) => name === skill || name.startsWith(`${skill}/`),
        )
      ) {
        firstExpectedLoadIndex = index;
      }
    }
    if (!classified.isSkillLoad && isActivity(classified, before)) {
      firstCodeIndex ??= index;
    }
  }

  let verdict;
  if (expected.length) {
    if (firstExpectedLoadIndex === null) {
      verdict = "missed";
    } else if (firstCodeIndex !== null && firstExpectedLoadIndex > firstCodeIndex) {
      verdict = "late";
    } else {
      verdict = "triggered";
    }
  } else {
    verdict = firstPackLoadIndex === null ? "clean" : "unexpected";
  }

  return {
    verdict,
    expectSkill,
    before,
    loadedSkills,
    foreignSkills,
    loadedMarkers,
    markerConfirmed: expected.length
      ? expected.some((skill) => loadedMarkers.includes(skill))
      : undefined,
    firstLoadIndex: firstAnyLoadIndex,
    firstExpectedLoadIndex,
    firstCodeIndex,
  };
}

export function summarize(results) {
  const counts = {
    triggered: 0,
    late: 0,
    missed: 0,
    clean: 0,
    unexpected: 0,
    error: 0,
  };
  for (const result of results) {
    if (result && result.verdict in counts) counts[result.verdict] += 1;
  }
  const expectedCases = counts.triggered + counts.late + counts.missed;
  const controlCases = counts.clean + counts.unexpected;
  return {
    total: results.length,
    ...counts,
    errors: counts.error,
    expectedCases,
    controlCases,
    triggerRate: expectedCases ? counts.triggered / expectedCases : 0,
    falsePositiveRate: controlCases ? counts.unexpected / controlCases : 0,
  };
}

export function aggregateCases(results) {
  const map = new Map();
  for (const result of results) {
    const id = result.caseId ?? result.id;
    if (!map.has(id)) {
      map.set(id, {
        id,
        prompt: result.prompt,
        expectSkill: result.expectSkill,
        reps: 0,
        triggered: 0,
        late: 0,
        missed: 0,
        clean: 0,
        unexpected: 0,
        error: 0,
        markerConfirmed: 0,
        elapsedMs: 0,
        loadedSkills: [],
      });
    }
    const aggregate = map.get(id);
    aggregate.reps += 1;
    if (result.verdict in aggregate) aggregate[result.verdict] += 1;
    if (result.markerConfirmed) aggregate.markerConfirmed += 1;
    aggregate.elapsedMs += result.elapsedMs ?? 0;
    for (const skill of result.loadedSkills ?? []) {
      if (!aggregate.loadedSkills.includes(skill)) {
        aggregate.loadedSkills.push(skill);
      }
    }
  }
  return [...map.values()].map((aggregate) => ({
    ...aggregate,
    avgMs: aggregate.reps
      ? Math.round(aggregate.elapsedMs / aggregate.reps)
      : 0,
    triggerRate: aggregate.expectSkill
      ? aggregate.triggered / aggregate.reps
      : null,
  }));
}

export function shouldStopEarly(
  updates,
  expectSkill,
  before = "code",
  packSkills = null,
) {
  const list = Array.isArray(updates) ? updates : [];
  const expected = expectedSkills(expectSkill);
  let expectedLoaded = false;
  for (const update of list) {
    if (!update || update.sessionUpdate !== "tool_call") continue;
    const classified = classifyUpdate(update);
    if (classified.isSkillLoad) {
      if (!expected.length) {
        if (inPack(classified.skillName ?? "", packSkills)) {
          return "unexpected-skill";
        }
        continue;
      }
      const name = classified.skillName ?? "";
      if (
        expected.some(
          (skill) => name === skill || name.startsWith(`${skill}/`),
        )
      ) {
        expectedLoaded = true;
      }
    } else if (expected.length && !expectedLoaded && isActivity(classified, before)) {
      return "code-before-skill";
    }
  }
  return null;
}

export function finalVerdict({ analysis, error, hasToolCalls }) {
  if (!error || hasToolCalls) return analysis.verdict;
  return "error";
}

export function normalizeCases(raw) {
  if (!Array.isArray(raw)) {
    throw new Error("cases: expected an array");
  }
  return raw.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`cases[${index}]: expected an object`);
    }
    const id = stringValue(item.id);
    if (!id) throw new Error(`cases[${index}]: missing id`);
    const prompt = stringValue(item.prompt);
    if (!prompt) throw new Error(`cases[${index}]: missing prompt`);
    const expectSkill =
      item.expectSkill === undefined || item.expectSkill === null
        ? null
        : item.expectSkill;
    if (Array.isArray(expectSkill)) {
      if (
        expectSkill.length === 0 ||
        expectSkill.some(
          (name) => typeof name !== "string" || !name.trim(),
        )
      ) {
        throw new Error(
          `cases[${index}]: expectSkill list must contain non-empty strings`,
        );
      }
    } else if (
      expectSkill !== null &&
      (typeof expectSkill !== "string" || !expectSkill.trim())
    ) {
      throw new Error(`cases[${index}]: expectSkill must be a string or null`);
    }
    const before = item.before === undefined ? "code" : item.before;
    if (!["code", "execute", "any-tool"].includes(before)) {
      throw new Error(
        `cases[${index}]: before must be code, execute, or any-tool`,
      );
    }
    return { id, prompt, expectSkill, before };
  });
}

export const BOOTSTRAP_V1 = `# 技能使用规则

<EXTREMELY_IMPORTANT>
你有可用的技能（skills）。在开始任何实现、修改文件或执行命令之前，必须先检查是否有适用的技能。

- 只要有 1% 的可能适用，就必须先调用 load_skill 加载它，再行动。
- 新建功能、页面、组件或做设计讨论 → 先加载 brainstorm。
- 测试失败、构建失败或行为异常 → 先加载 debug。
- 重构、多文件改动或需要实现计划 → 先加载 plan。
- 不要在未加载技能的情况下直接写文件。
- 技能列表在你的系统指令中；按名称加载即可。

ZODER_BOOTSTRAP: v1
</EXTREMELY_IMPORTANT>`;

export const BOOTSTRAP_V2 = `# 技能使用规则

<EXTREMELY_IMPORTANT>
你有可用的技能（skills）。在开始实现、修改文件或执行命令之前，先判断任务大小。

如果这是一个小而明确的改动，直接做，不要加载技能：
- 改颜色、文案、间距或单个样式值
- 单行修复、明确的一处替换
- 用户已经把要改什么、改成什么说清楚了

否则，检查是否有适用的技能；只要有 1% 的可能适用，就必须先调用 load_skill 加载它，再行动：
- 新建功能、页面、组件，或需求不明确、需要设计讨论 → 先加载 brainstorm
- 测试失败、构建失败或行为异常 → 先加载 debug
- 重构、多文件改动或需要实现计划 → 先加载 plan

技能列表在你的系统指令中；按名称加载即可。

ZODER_BOOTSTRAP: v2
</EXTREMELY_IMPORTANT>`;

export const BOOTSTRAP_V3 = `# 技能使用规则

<EXTREMELY_IMPORTANT>
你有可用的技能（skills）。在开始任何实现、修改文件或执行命令之前，必须先检查是否有适用的技能；只要有 1% 的可能适用，就必须先调用 load_skill 加载它，再行动。

唯一例外：当且仅当用户明确要求改颜色、文案、间距或单个样式值，或做单行修复，并且已经说清要改成什么时，可以直接做，不加载技能。不要把这个例外扩大；新功能、重构、调试，以及任何需要判断的任务，仍然按上面的规则先加载技能。

- 新建功能、页面、组件或做设计讨论 → 先加载 brainstorm。
- 测试失败、构建失败或行为异常 → 先加载 debug。
- 重构、多文件改动或需要实现计划 → 先加载 plan。
- 不要在未加载技能的情况下直接写文件。
- 技能列表在你的系统指令中；按名称加载即可。

ZODER_BOOTSTRAP: v3
</EXTREMELY_IMPORTANT>`;

export const BOOTSTRAP_V4 = `# 技能使用规则

<EXTREMELY_IMPORTANT>
你有可用的技能（skills）。在开始任何实现、修改文件或执行命令之前，必须先检查是否有适用的技能；只要有 1% 的可能适用，就必须先调用 load_skill 加载它，再行动。

唯一例外：当且仅当用户明确要求改颜色、文案、间距或单个样式值，或做单行修复，并且已经说清要改成什么时，可以直接做，不加载 brainstorm / plan / tdd。不要把这个例外扩大；新功能、重构、调试，以及任何需要判断的任务，仍然按上面的规则先加载技能。

- 新建功能、页面、组件或做设计讨论 → 先加载 brainstorm。
- 测试失败、构建失败或行为异常 → 先加载 debug。
- 重构、多文件改动或需要实现计划 → 先加载 plan。
- 实现功能、修复 bug 或修改行为 → 先加载 tdd。
- 准备声称完成、修好了或测试通过 → 先加载 verify。
- 不要在未加载技能的情况下直接写文件。
- 无论改动大小，声称完成前都要先加载 verify 并实际运行验证。
- 技能列表在你的系统指令中；按名称加载即可。

ZODER_BOOTSTRAP: v4
</EXTREMELY_IMPORTANT>`;

const BOOTSTRAP_VERSIONS = {
  v1: BOOTSTRAP_V1,
  v2: BOOTSTRAP_V2,
  v3: BOOTSTRAP_V3,
  v4: BOOTSTRAP_V4,
};

export const BOOTSTRAP = BOOTSTRAP_V1;

export function writeBootstrap(dir, version = "v1") {
  const content = BOOTSTRAP_VERSIONS[version];
  if (!content) throw new Error(`unknown bootstrap version: ${version}`);
  writeFileSync(join(dir, "AGENTS.md"), `${content}\n`, "utf8");
}

export function globalBootstrapDirs(home) {
  return [
    join(home, "Block", "goose", "config"),
    join(home, "goose-root", "config"),
  ];
}

export function writeSkillPack(dir, skills = DEFAULT_SKILLS) {
  for (const skill of skills) {
    const name = stringValue(skill.name);
    if (!name) throw new Error("skill: missing name");
    const description = stringValue(skill.description);
    if (!description) throw new Error(`skill ${name}: missing description`);
    const target = join(dir, ".agents", "skills", name);
    mkdirSync(target, { recursive: true });
    const body = stringValue(skill.body) || "";
    writeFileSync(
      join(target, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`,
      "utf8",
    );
  }
}

export function makeTemp(prefix) {
  const root = process.env.SKILL_TRIGGER_TMPDIR || tmpdir();
  try {
    return mkdtempSync(join(root, prefix));
  } catch {
    const fallback = join(ROOT, ".tmp_skill_trigger");
    mkdirSync(fallback, { recursive: true });
    return mkdtempSync(join(fallback, prefix));
  }
}

export function safeRemove(path) {
  try {
    rmSync(path, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 300,
    });
  } catch {
    // Windows can keep a locked file briefly after the engine exits.
  }
}

export const PROVIDER_PRESETS = {
  "zoder-deepseek": {
    file: "deepseek.json",
    displayName: "DeepSeek",
    env: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com/v1/chat/completions",
    models: ["deepseek-chat"],
  },
  "zoder-qwen": {
    file: "qwen.json",
    displayName: "通义千问",
    env: "DASHSCOPE_API_KEY",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
    models: ["qwen-max", "qwen-plus"],
  },
  "zoder-glm": {
    file: "glm.json",
    displayName: "智谱 GLM",
    env: "ZHIPU_API_KEY",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    models: ["glm-4.5", "glm-4-plus"],
  },
  "zoder-glm-coding": {
    file: "glm-coding.json",
    displayName: "智谱 GLM Coding",
    env: "ZHIPU_API_KEY",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
    models: ["glm-5.4", "glm-5.3-flash", "glm-5.2", "glm-4.5"],
  },
  "zoder-glm-coding-anthropic": {
    file: "glm-coding-anthropic.json",
    displayName: "智谱 GLM Coding (Anthropic)",
    env: "ZHIPU_API_KEY",
    baseUrl: "https://open.bigmodel.cn/api/anthropic",
    engine: "anthropic",
    models: ["glm-5.4", "glm-5.3-flash", "glm-5.2", "glm-4.5"],
  },
  "zoder-kimi": {
    file: "kimi.json",
    displayName: "Kimi",
    env: "MOONSHOT_API_KEY",
    baseUrl: "https://api.moonshot.cn/v1/chat/completions",
    models: ["kimi-k2-0711-preview", "moonshot-v1-128k"],
  },
  "zoder-doubao": {
    file: "doubao.json",
    displayName: "豆包（火山方舟）",
    env: "ARK_API_KEY",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
    models: ["ep-xxxxxxxx"],
  },
  "zoder-minimax": {
    file: "minimax.json",
    displayName: "MiniMax（编程套餐）",
    env: "MINIMAX_API_KEY",
    baseUrl: "https://api.minimax.cn/v1/chat/completions",
    models: ["MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M3"],
  },
};

export function providerJson(id) {
  const preset = PROVIDER_PRESETS[id];
  if (!preset) throw new Error(`unknown provider: ${id}`);
  return {
    name: id,
    engine: preset.engine ?? "openai",
    display_name: preset.displayName,
    api_key_env: preset.env,
    base_url: preset.baseUrl,
    models: preset.models.map((name) => ({ name, context_limit: 131072 })),
    supports_streaming: true,
    requires_auth: true,
    timeout_seconds: 600,
    max_retries: 3,
    initial_retry_interval_ms: 1000,
    max_retry_interval_ms: 30000,
  };
}

export function writeEngineHome(home, provider, model) {
  const preset = PROVIDER_PRESETS[provider];
  if (!preset) throw new Error(`unknown provider: ${provider}`);
  const configYaml = [
    `GOOSE_PROVIDER: ${provider}`,
    `GOOSE_MODEL: ${model}`,
    "GOOSE_MODE: auto",
    'CONTEXT_FILE_NAMES: [".goosehints", "AGENTS.md", "CLAUDE.md"]',
    "",
  ].join("\n");
  const providerFile = `${JSON.stringify(providerJson(provider), null, 2)}\n`;
  const roots = [
    join(home, "Block", "goose", "config"),
    join(home, "goose-root", "config"),
  ];
  for (const configDir of roots) {
    mkdirSync(join(configDir, "custom_providers"), { recursive: true });
    writeFileSync(join(configDir, "config.yaml"), configYaml, "utf8");
    writeFileSync(
      join(configDir, "custom_providers", preset.file),
      providerFile,
      "utf8",
    );
  }
  mkdirSync(join(home, "temp"), { recursive: true });
}

export function engineEnv({
  home,
  token,
  provider,
  model,
  baseEnv = process.env,
  isolateGlobalSkills = false,
}) {
  const env = {
    ...baseEnv,
    APPDATA: home,
    LOCALAPPDATA: home,
    USERPROFILE: home,
    HOME: home,
    GOOSE_PATH_ROOT: join(home, "goose-root"),
    TEMP: join(home, "temp"),
    TMP: join(home, "temp"),
    GOOSE_DISABLE_TELEMETRY: "1",
    // The engine resolves its home through the Windows Profile API, so it
    // still sees the real ~/.agents/skills and ~/.claude plugin hooks. Disabling
    // the security plugin keeps its venv bootstrap from stalling a run.
    SECURITY_GUIDANCE_DISABLE: "1",
    SECURITY_WARNINGS_STATE_DIR: join(home, "security-state"),
    GOOSE_SERVER__SECRET_KEY: token,
    GOOSE_PROVIDER: provider,
    GOOSE_MODEL: model,
    GOOSE_MODE: "auto",
  };
  if (isolateGlobalSkills) env.GOOSE_DISABLE_GLOBAL_SKILLS = "1";
  if (process.platform === "win32") env.GOOSE_SHELL = "powershell";
  return env;
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function findFreePort() {
  return new Promise((ok, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
}

async function waitForEngine(port, token, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1000);
      const response = await fetch(
        `http://127.0.0.1:${port}/mcp-app-proxy?secret=${encodeURIComponent(token)}`,
        { signal: controller.signal },
      );
      clearTimeout(timer);
      const text = await response.text();
      if (response.ok && text.includes("MCP App Sandbox")) return true;
    } catch {
      // engine not listening yet
    }
    await sleep(200);
  }
  return false;
}

export async function startEngine({
  engineBin,
  home,
  provider,
  model,
  logPath,
  isolateGlobalSkills = false,
  timeoutMs = 30000,
}) {
  const token = randomBytes(32).toString("hex");
  const port = await findFreePort();
  const log = createWriteStream(logPath, { flags: "a" });
  const child = spawn(
    engineBin,
    ["serve", "--host", "127.0.0.1", "--port", String(port), "--enable-scheduler"],
    {
      env: engineEnv({
        home,
        token,
        provider,
        model,
        isolateGlobalSkills,
      }),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  let exitCode = null;
  child.once("exit", (code) => {
    exitCode = code ?? -1;
  });

  const ready = await waitForEngine(port, token, timeoutMs);
  if (!ready) {
    try {
      child.kill();
    } catch {
      // already gone
    }
    throw new Error(
      exitCode === null
        ? `engine did not become ready on port ${port}; see ${logPath}`
        : `engine exited with code ${exitCode}; see ${logPath}`,
    );
  }
  return {
    port,
    token,
    child,
    stop() {
      try {
        child.kill();
      } catch {
        // already gone
      }
      log.end();
    },
  };
}

export class AcpClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.updateHandler = null;
    this.closed = false;
  }

  async open(timeoutMs = 10000) {
    this.ws = new WebSocket(this.url);
    await new Promise((ok, fail) => {
      const timer = setTimeout(
        () => fail(new Error("websocket open timeout")),
        timeoutMs,
      );
      this.ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          ok();
        },
        { once: true },
      );
      this.ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          fail(new Error("websocket connection failed"));
        },
        { once: true },
      );
    });
    this.ws.addEventListener("message", (event) => this.onMessage(event));
    this.ws.addEventListener("close", () => this.onClose());
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  request(method, params, timeoutMs = 120000) {
    if (this.closed) return Promise.reject(new Error("connection closed"));
    const id = this.nextId++;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`${method}: timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { ok, fail, timer, method });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  onMessage(event) {
    let message;
    try {
      message =
        typeof event.data === "string"
          ? JSON.parse(event.data)
          : JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.id !== undefined && message.method) {
      void this.onServerRequest(message);
      return;
    }
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.fail(
          new Error(
            `${pending.method}: ${
              message.error.message ?? JSON.stringify(message.error)
            }`,
          ),
        );
      } else {
        pending.ok(message.result);
      }
      return;
    }
    if (message.method === "session/update" && this.updateHandler) {
      this.updateHandler(message.params.update, message.params);
    }
  }

  async onServerRequest(message) {
    const { id, method, params } = message;
    const respond = (result) =>
      this.send({ jsonrpc: "2.0", id, result });
    const reject = (text) =>
      this.send({ jsonrpc: "2.0", id, error: { code: -32601, message: text } });
    try {
      if (method === "session/request_permission") {
        const options = params?.options ?? [];
        const option =
          options.find((item) => item.kind === "allow_once") ?? options[0];
        respond({
          outcome: option
            ? { outcome: "selected", optionId: option.optionId }
            : { outcome: "cancelled" },
        });
        return;
      }
      if (method === "fs/read_text_file") {
        respond({ content: readFileSync(params.path, "utf8") });
        return;
      }
      if (method === "fs/write_text_file") {
        mkdirSync(dirname(params.path), { recursive: true });
        writeFileSync(params.path, params.content ?? "", "utf8");
        respond({});
        return;
      }
      if (method === "elicitation/create") {
        respond({ action: "decline" });
        return;
      }
      reject(`unsupported client method: ${method}`);
    } catch (error) {
      reject(String(error?.message ?? error));
    }
  }

  onClose() {
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.fail(new Error("connection closed"));
    }
    this.pending.clear();
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // already closed
    }
  }
}

export async function initializeClient(client) {
  return client.request(
    "initialize",
    {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: false,
      },
      clientInfo: { name: "zoder-skill-trigger-eval", version: "0.1.0" },
    },
    15000,
  );
}

export function assistantText(updates) {
  return updates
    .filter((update) => update?.sessionUpdate === "agent_message_chunk")
    .map((update) => update?.content?.text ?? "")
    .join("");
}

export function toolSummary(updates) {
  return updates
    .filter((update) => update?.sessionUpdate === "tool_call")
    .map((update) => {
      const classified = classifyUpdate(update);
      return {
        toolName: classified.toolName,
        title: classified.title,
        kind: classified.kind,
        skillName: classified.skillName,
      };
    });
}

async function runCase({
  client,
  id,
  caseId,
  rep,
  prompt,
  expectSkill,
  before,
  packSkills,
  baseline,
  bootstrap,
  timeoutMs,
  keep,
}) {
  const workspace = makeTemp("zoder-skill-case-");
  if (!baseline) writeSkillPack(workspace);
  if (bootstrap) writeBootstrap(workspace, bootstrap);
  const updates = [];
  let sessionId = null;
  let cancelReason = null;
  let resolveCancel = null;
  const cancelled = new Promise((resolveCancelPromise) => {
    resolveCancel = resolveCancelPromise;
  });

  client.updateHandler = (update, params) => {
    if (!update) return;
    if (sessionId && params?.sessionId && params.sessionId !== sessionId) return;
    updates.push(update);
    if (cancelReason) return;
    const reason = shouldStopEarly(updates, expectSkill, before, packSkills);
    if (reason) {
      cancelReason = reason;
      if (sessionId) {
        try {
          client.notify("session/cancel", { sessionId });
        } catch {
          // connection may be gone
        }
      }
      resolveCancel(reason);
    }
  };

  const started = Date.now();
  let stopReason = null;
  let error = null;
  try {
    const created = await client.request(
      "session/new",
      { cwd: workspace, mcpServers: [] },
      30000,
    );
    sessionId = created.sessionId;
    const promptPromise = client.request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: prompt }] },
      timeoutMs,
    );
    promptPromise.catch(() => {
      // A cancelled prompt may reject after the race has already settled.
    });
    const outcome = await Promise.race([
      promptPromise,
      cancelled.then((reason) => ({ earlyStop: reason })),
    ]);
    stopReason = outcome?.earlyStop ? "cancelled" : (outcome?.stopReason ?? null);
  } catch (promptError) {
    error = String(promptError?.message ?? promptError);
    if (sessionId) {
      try {
        client.notify("session/cancel", { sessionId });
      } catch {
        // connection may be gone
      }
    }
  }

  if (cancelReason) await sleep(500);

  const analysis = analyzeTrace(updates, { expectSkill, before, packSkills });
  const hasToolCalls = updates.some(
    (update) => update?.sessionUpdate === "tool_call",
  );
  const timedOut = Boolean(error && /timeout/i.test(error));
  const result = {
    id,
    caseId: caseId ?? id,
    rep: rep ?? 1,
    prompt,
    expectSkill,
    before,
    verdict: finalVerdict({ analysis, error, hasToolCalls }),
    loadedSkills: analysis.loadedSkills,
    foreignSkills: analysis.foreignSkills,
    loadedMarkers: analysis.loadedMarkers,
    markerConfirmed: analysis.markerConfirmed,
    firstLoadIndex: analysis.firstLoadIndex,
    firstExpectedLoadIndex: analysis.firstExpectedLoadIndex,
    firstCodeIndex: analysis.firstCodeIndex,
    earlyStop: cancelReason,
    timedOut,
    stopReason,
    elapsedMs: Date.now() - started,
    error,
    toolCalls: toolSummary(updates),
    assistantText: assistantText(updates).slice(0, 2000),
    workspace: keep ? workspace : undefined,
  };
  if (!keep) safeRemove(workspace);
  return result;
}

export function defaultEngineBin() {
  const candidates = [
    join(
      ROOT,
      "apps",
      "desktop",
      "src-tauri",
      "binaries",
      "zoder-engine-x86_64-pc-windows-msvc.exe",
    ),
    join(ROOT, "apps", "desktop", "src-tauri", "binaries", "zoder-engine.exe"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? "goose";
}

function defaultTargets() {
  return Object.entries(PROVIDER_PRESETS)
    .filter(([, preset]) => process.env[preset.env])
    .map(([provider, preset]) => `${provider}:${preset.models[0]}`);
}

export function isRecoverableError(error) {
  if (!error) return false;
  const text = String(error);
  return (
    text.includes("session/new: timeout") ||
    text.includes("connection closed") ||
    text.includes("websocket") ||
    text.includes("socket hang up") ||
    text.includes("ECONNRESET") ||
    text.includes("ECONNREFUSED")
  );
}

async function runTarget({
  target,
  cases,
  engineBin,
  baseline,
  bootstrap,
  bootstrapGlobal,
  isolateGlobalSkills,
  timeoutMs,
  keep,
  logDir,
  reps,
}) {
  const separator = target.indexOf(":");
  const provider = separator < 0 ? target : target.slice(0, separator);
  const preset = PROVIDER_PRESETS[provider];
  if (!preset) throw new Error(`unknown provider: ${provider}`);
  const model =
    separator < 0 ? preset.models[0] : target.slice(separator + 1);
  if (!model) throw new Error(`target has no model: ${target}`);
  if (!process.env[preset.env]) {
    throw new Error(`${provider}: ${preset.env} is not set`);
  }

  const home = makeTemp("zoder-skill-home-");
  writeEngineHome(home, provider, model);
  if (bootstrapGlobal && bootstrap) {
    for (const dir of globalBootstrapDirs(home)) {
      writeBootstrap(dir, bootstrap);
    }
  }
  const logPath = join(logDir, `${provider}-${model}.log`);
  const connect = async () => {
    const engine = await startEngine({
      engineBin,
      home,
      provider,
      model,
      logPath,
      isolateGlobalSkills,
    });
    const client = new AcpClient(
      `ws://127.0.0.1:${engine.port}/acp?token=${encodeURIComponent(engine.token)}`,
    );
    await client.open();
    await initializeClient(client);
    return { engine, client };
  };
  let { engine, client } = await connect();
  const packSkills = DEFAULT_SKILLS.map((skill) => skill.name);
  const runOne = (item, rep) =>
    runCase({
      client,
      id: item.id,
      caseId: item.id,
      rep,
      prompt: item.prompt,
      expectSkill: item.expectSkill,
      before: item.before ?? "code",
      packSkills,
      baseline,
      bootstrap: bootstrapGlobal ? false : bootstrap,
      timeoutMs,
      keep,
    });
  try {
    const results = [];
    for (let rep = 1; rep <= reps; rep += 1) {
      for (const item of cases) {
        let result = await runOne(item, rep);
        if (result.verdict === "error" && isRecoverableError(result.error)) {
          console.error(`reconnecting after ${result.error}`);
          client.close();
          engine.stop();
          await sleep(500);
          ({ engine, client } = await connect());
          result = { ...(await runOne(item, rep)), recovered: true };
        }
        results.push(result);
      }
    }
    return { provider, model, results };
  } finally {
    client.close();
    engine.stop();
    await sleep(300);
    if (!keep) safeRemove(home);
  }
}

function parseArgs(argv) {
  const options = {
    targets: [],
    provider: null,
    model: null,
    cases: null,
    baseline: false,
    bootstrap: false,
    bootstrapGlobal: false,
    isolateGlobalSkills: false,
    keep: false,
    timeoutMs: 120000,
    reps: 1,
    engine: null,
    out: null,
    dryRun: false,
    trace: null,
    expect: null,
    failOnMiss: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg}: missing value`);
      return argv[index];
    };
    switch (arg) {
      case "--target":
        options.targets.push(value());
        break;
      case "--provider":
        options.provider = value();
        break;
      case "--model":
        options.model = value();
        break;
      case "--cases":
        options.cases = value();
        break;
      case "--baseline":
        options.baseline = true;
        break;
      case "--bootstrap": {
        const candidate = argv[index + 1];
        if (
          candidate === "v1" ||
          candidate === "v2" ||
          candidate === "v3" ||
          candidate === "v4"
        ) {
          options.bootstrap = candidate;
          index += 1;
        } else {
          options.bootstrap = "v1";
        }
        break;
      }
      case "--bootstrap-global":
        options.bootstrapGlobal = true;
        break;
      case "--isolate-global-skills":
        options.isolateGlobalSkills = true;
        break;
      case "--keep":
        options.keep = true;
        break;
      case "--timeout":
        options.timeoutMs = Number(value()) * 1000;
        break;
      case "--reps":
        options.reps = Math.max(1, Number(value()) || 1);
        break;
      case "--engine":
        options.engine = value();
        break;
      case "--out":
        options.out = value();
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--trace":
        options.trace = value();
        break;
      case "--expect":
        options.expect = value();
        break;
      case "--fail-on-miss":
        options.failOnMiss = true;
        break;
      case "--help":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (options.provider) {
    options.targets.push(
      options.model
        ? `${options.provider}:${options.model}`
        : options.provider,
    );
  }
  return options;
}

function printHelp() {
  console.log(`Usage: node scripts/skill-trigger-eval.mjs [options]

Runs skill-trigger acceptance cases against the built-in goose engine.

Options:
  --target <provider>:<model>  Run one provider/model (repeatable).
  --provider <id>              Shorthand for one target.
  --model <name>               Model for --provider.
  --cases <file>               JSON array of cases.
  --baseline                   Run without installing the skill pack.
  --bootstrap [v1|v2|v3|v4]    Add an AGENTS.md bootstrap (default v1; v2/v3/v4 exempt small changes).
  --bootstrap-global           Write the bootstrap into the engine config dirs instead of the workspace.
  --isolate-global-skills      Hide user-global skills and user plugin skills for the run.
  --timeout <seconds>          Per-case timeout (default 120).
  --reps <n>                   Repeat every case n times (default 1; use 3+ for a stable rate).
  --engine <path>              Engine binary (default: bundled zoder-engine).
  --out <file>                 Result JSON path.
  --keep                       Keep temp workspaces and engine homes.
  --fail-on-miss               Exit 1 when a case misses or misfires.
  --dry-run                    Analyze a trace instead of launching the engine.
  --trace <file>               Trace JSON for --dry-run.
  --expect <skill>             Expected skill for --dry-run.

Environment:
  SKILL_TRIGGER_TMPDIR         Temp root for workspaces and engine homes.
`);
}

function formatTable(targets) {
  const lines = [];
  const header = [
    "provider/model".padEnd(36),
    "case".padEnd(16),
    "verdict".padEnd(12),
    "loaded".padEnd(18),
    "time".padEnd(7),
  ].join(" ");
  lines.push(header, "-".repeat(header.length));
  for (const target of targets) {
    const showRep = target.results.some((result) => (result.rep ?? 1) > 1);
    for (const result of target.results) {
      const label = showRep
        ? `${result.caseId ?? result.id}#${result.rep}`
        : String(result.id);
      lines.push(
        [
          `${target.provider}/${target.model}`.padEnd(36),
          label.padEnd(16),
          String(result.verdict).padEnd(12),
          (result.loadedSkills.join(",") || "-").padEnd(18),
          `${(result.elapsedMs / 1000).toFixed(1)}s`.padEnd(7),
        ].join(" "),
      );
    }
  }
  return lines.join("\n");
}

function hasFailure(targets) {
  return targets.some((target) =>
    target.results.some(
      (result) =>
        result.verdict === "late" ||
        result.verdict === "missed" ||
        result.verdict === "unexpected" ||
        result.verdict === "error",
    ),
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.dryRun) {
    if (!options.trace) {
      console.log(JSON.stringify(DEFAULT_CASES, null, 2));
      return;
    }
    const parsed = JSON.parse(readFileSync(options.trace, "utf8"));
    const updates = Array.isArray(parsed) ? parsed : parsed.updates;
    console.log(
      JSON.stringify(
        analyzeTrace(updates, { expectSkill: options.expect || null }),
        null,
        2,
      ),
    );
    return;
  }

  const cases = options.cases
    ? normalizeCases(JSON.parse(readFileSync(options.cases, "utf8")))
    : DEFAULT_CASES;
  const targets = options.targets.length
    ? options.targets
    : defaultTargets();
  if (!targets.length) {
    throw new Error(
      "no target: set a provider API key or pass --target <provider>:<model>",
    );
  }

  const outDir = join(ROOT, "eval", "skill-trigger-results");
  mkdirSync(outDir, { recursive: true });
  const logDir = join(outDir, "logs");
  mkdirSync(logDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const engineBin = options.engine || defaultEngineBin();
  console.log(
    `engine: ${engineBin} | baseline: ${options.baseline} | bootstrap: ${options.bootstrap || false}${options.bootstrapGlobal ? " (global)" : ""}${options.isolateGlobalSkills ? " | global skills: disabled" : ""} | targets: ${targets.join(", ")}`,
  );

  const runs = [];
  for (const target of targets) {
    console.log(`\n== ${target} ==`);
    try {
      const run = await runTarget({
        target,
        cases,
        engineBin,
        baseline: options.baseline,
        bootstrap: options.bootstrap,
        bootstrapGlobal: options.bootstrapGlobal,
        isolateGlobalSkills: options.isolateGlobalSkills,
        timeoutMs: options.timeoutMs,
        keep: options.keep,
        logDir,
        reps: options.reps,
      });
      runs.push(run);
      const summary = summarize(run.results);
      console.log(
        `trigger ${summary.triggered}/${summary.expectedCases} (${(summary.triggerRate * 100).toFixed(0)}%), ` +
          `false-positive ${summary.unexpected}/${summary.controlCases}, errors ${summary.errors}`,
      );
    } catch (error) {
      console.error(`target failed: ${error.message}`);
      const separator = target.indexOf(":");
      runs.push({
        provider: separator < 0 ? target : target.slice(0, separator),
        model: separator < 0 ? "" : target.slice(separator + 1),
        results: cases.map((item) => ({
          ...item,
          verdict: "error",
          loadedSkills: [],
          error: String(error.message ?? error),
          elapsedMs: 0,
          toolCalls: [],
          assistantText: "",
        })),
      });
    }
  }

  console.log(`\n${formatTable(runs)}`);
  for (const run of runs) {
    const summary = summarize(run.results);
    console.log(
      `${run.provider}/${run.model}: triggered ${summary.triggered}/${summary.expectedCases}, ` +
        `late ${summary.late}, missed ${summary.missed}, unexpected ${summary.unexpected}, ` +
        `clean ${summary.clean}, errors ${summary.errors}`,
    );
    for (const aggregate of aggregateCases(run.results)) {
      if (aggregate.expectSkill) {
        console.log(
          `  ${aggregate.id}: trigger ${aggregate.triggered}/${aggregate.reps} ` +
            `(marker ${aggregate.markerConfirmed}), late ${aggregate.late}, ` +
            `missed ${aggregate.missed}, err ${aggregate.error}`,
        );
      } else {
        console.log(
          `  ${aggregate.id}: clean ${aggregate.clean}/${aggregate.reps}, ` +
            `unexpected ${aggregate.unexpected}, err ${aggregate.error}`,
        );
      }
    }
  }

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    baseline: options.baseline,
    bootstrap: options.bootstrap,
    bootstrapGlobal: options.bootstrapGlobal,
    isolateGlobalSkills: options.isolateGlobalSkills,
    engine: engineBin,
    reps: options.reps,
    cases,
    targets: runs.map((run) => ({
      ...run,
      summary: summarize(run.results),
      caseAggregates: aggregateCases(run.results),
    })),
  };
  const outPath =
    options.out ||
    join(
      outDir,
      `skill-trigger-${startedAt.replace(/[:.]/g, "-")}${
        options.baseline ? "-baseline" : ""
      }${options.bootstrap ? `-bootstrap-${options.bootstrap}` : ""}${
        options.isolateGlobalSkills ? "-isolated" : ""
      }.json`,
    );
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`\nreport: ${outPath}`);

  if (options.failOnMiss && hasFailure(runs)) process.exitCode = 1;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((error) => {
    console.error(error?.stack ?? String(error));
    process.exitCode = 1;
  });
}
