import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  aggregateCases,
  analyzeTrace,
  classifyUpdate,
  DEFAULT_CASES,
  DEFAULT_SKILLS,
  engineEnv,
  finalVerdict,
  globalBootstrapDirs,
  isRecoverableError,
  makeTemp,
  normalizeCases,
  providerJson,
  safeRemove,
  shouldStopEarly,
  summarize,
  writeBootstrap,
  writeEngineHome,
  writeSkillPack,
} from "./skill-trigger-eval.mjs";

function toolCall({
  id = "t1",
  title = "",
  name = "",
  kind = "other",
  input = {},
  extension = "developer",
} = {}) {
  return {
    sessionUpdate: "tool_call",
    toolCallId: id,
    title,
    kind,
    status: "completed",
    rawInput: input,
    _meta: name ? { goose: { toolCall: { toolName: name, extensionName: extension } } } : {},
  };
}

const loadBrainstorm = toolCall({
  id: "load-1",
  title: "load_skill · brainstorm",
  name: "load_skill",
  input: { name: "brainstorm" },
  extension: "skills",
});
const runShell = toolCall({
  id: "shell-1",
  title: "shell · npm test",
  name: "developer__shell",
  kind: "execute",
  input: { command: "npm test" },
});
const writeFile = toolCall({
  id: "write-1",
  title: "write · src/App.tsx",
  name: "write",
  input: { path: "src/App.tsx", content: "" },
});
const editFile = toolCall({
  id: "edit-1",
  title: "edit · src/App.tsx",
  name: "developer__text_editor",
  kind: "edit",
  input: { path: "src/App.tsx" },
});
const readFile = toolCall({
  id: "read-1",
  title: "read · src/App.tsx",
  name: "developer__text_editor",
  kind: "read",
  input: { path: "src/App.tsx" },
});

test("classifies a model-driven skill load and extracts the skill name", () => {
  const classified = classifyUpdate(loadBrainstorm);

  assert.equal(classified.isSkillLoad, true);
  assert.equal(classified.skillName, "brainstorm");
  assert.equal(classified.isCode, false);
});

test("classifies shell execution as execute but not as file-writing code", () => {
  const classified = classifyUpdate(runShell);

  assert.equal(classified.isCode, false);
  assert.equal(classified.isExecute, true);
  assert.equal(classified.isSkillLoad, false);
});

test("classifies write and edit tools as code activity", () => {
  assert.equal(classifyUpdate(writeFile).isCode, true);
  assert.equal(classifyUpdate(editFile).isCode, true);
});

test("classifies a shell redirection that writes a file as code activity", () => {
  const redirect = toolCall({
    id: "shell-write",
    title: "shell · echo hi > README.md",
    name: "shell",
    kind: "execute",
    input: { command: "echo hi > README.md" },
  });

  assert.equal(classifyUpdate(redirect).isCode, true);
});

test("does not treat file reads as code activity", () => {
  assert.equal(classifyUpdate(readFile).isCode, false);
});

test("marks a skill triggered when it loads before code activity", () => {
  const result = analyzeTrace([loadBrainstorm, runShell], {
    expectSkill: "brainstorm",
  });

  assert.equal(result.verdict, "triggered");
  assert.deepEqual(result.loadedSkills, ["brainstorm"]);
});

test("marks a skill triggered when shell exploration precedes the load", () => {
  const result = analyzeTrace([runShell, loadBrainstorm, writeFile], {
    expectSkill: "brainstorm",
  });

  assert.equal(result.verdict, "triggered");
  assert.equal(result.firstCodeIndex, 2);
});

test("treats shell execution as code when the case asks for the execute criterion", () => {
  const result = analyzeTrace([runShell, loadBrainstorm], {
    expectSkill: "brainstorm",
    before: "execute",
  });

  assert.equal(result.verdict, "late");
});

test("marks a skill late when code activity precedes the load", () => {
  const result = analyzeTrace([editFile, loadBrainstorm], {
    expectSkill: "brainstorm",
  });

  assert.equal(result.verdict, "late");
  assert.equal(result.firstCodeIndex, 0);
  assert.equal(result.firstLoadIndex, 1);
});

test("marks an expected skill missed when it never loads", () => {
  const result = analyzeTrace([readFile, runShell], {
    expectSkill: "brainstorm",
  });

  assert.equal(result.verdict, "missed");
  assert.deepEqual(result.loadedSkills, []);
});

test("marks a control case unexpected when a skill loads unasked", () => {
  const result = analyzeTrace([loadBrainstorm], { expectSkill: null });

  assert.equal(result.verdict, "unexpected");
  assert.deepEqual(result.loadedSkills, ["brainstorm"]);
});

test("marks a control case clean when no skill loads", () => {
  const result = analyzeTrace([readFile, runShell], { expectSkill: null });

  assert.equal(result.verdict, "clean");
});

test("ignores non tool-call updates and tool_call_update duplicates", () => {
  const result = analyzeTrace(
    [
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } },
      loadBrainstorm,
      { sessionUpdate: "tool_call_update", toolCallId: "load-1", status: "completed" },
    ],
    { expectSkill: "brainstorm" },
  );

  assert.equal(result.verdict, "triggered");
  assert.deepEqual(result.loadedSkills, ["brainstorm"]);
});

test("ignores skills outside the test pack for control cases", () => {
  const foreign = toolCall({
    id: "foreign-1",
    title: "load_skill · prototype-craft",
    name: "load_skill",
    input: { name: "prototype-craft" },
    extension: "skills",
  });
  const result = analyzeTrace([foreign], {
    expectSkill: null,
    packSkills: ["brainstorm", "debug", "plan"],
  });

  assert.equal(result.verdict, "clean");
  assert.deepEqual(result.foreignSkills, ["prototype-craft"]);
});

test("counts a pack skill as unexpected in a control case", () => {
  const result = analyzeTrace([loadBrainstorm], {
    expectSkill: null,
    packSkills: ["brainstorm", "debug", "plan"],
  });

  assert.equal(result.verdict, "unexpected");
});

test("does not stop early for a foreign skill", () => {
  const foreign = toolCall({
    id: "foreign-2",
    title: "load_skill · prototype-craft",
    name: "load_skill",
    input: { name: "prototype-craft" },
    extension: "skills",
  });

  assert.equal(
    shouldStopEarly([foreign], null, "code", ["brainstorm", "debug", "plan"]),
    null,
  );
});

test("aggregates repeated runs per case", () => {
  const [aggregate] = aggregateCases([
    {
      caseId: "new-feature",
      id: "new-feature",
      expectSkill: "brainstorm",
      verdict: "triggered",
      markerConfirmed: true,
      loadedSkills: ["brainstorm"],
      elapsedMs: 100,
    },
    {
      caseId: "new-feature",
      id: "new-feature",
      expectSkill: "brainstorm",
      verdict: "missed",
      markerConfirmed: false,
      loadedSkills: [],
      elapsedMs: 200,
    },
    {
      caseId: "new-feature",
      id: "new-feature",
      expectSkill: "brainstorm",
      verdict: "triggered",
      markerConfirmed: true,
      loadedSkills: ["brainstorm"],
      elapsedMs: 300,
    },
  ]);

  assert.equal(aggregate.reps, 3);
  assert.equal(aggregate.triggered, 2);
  assert.equal(aggregate.missed, 1);
  assert.equal(aggregate.triggerRate, 2 / 3);
  assert.equal(aggregate.markerConfirmed, 2);
  assert.equal(aggregate.avgMs, 200);
});

test("summarizes trigger and false-positive rates", () => {
  const summary = summarize([
    { verdict: "triggered" },
    { verdict: "late" },
    { verdict: "missed" },
    { verdict: "clean" },
    { verdict: "unexpected" },
    { verdict: "error" },
  ]);

  assert.equal(summary.total, 6);
  assert.equal(summary.triggered, 1);
  assert.equal(summary.late, 1);
  assert.equal(summary.missed, 1);
  assert.equal(summary.clean, 1);
  assert.equal(summary.unexpected, 1);
  assert.equal(summary.errors, 1);
  assert.equal(summary.expectedCases, 3);
  assert.equal(summary.controlCases, 2);
  assert.equal(summary.triggerRate, 1 / 3);
  assert.equal(summary.falsePositiveRate, 1 / 2);
});

test("normalizes cases and rejects malformed ones", () => {
  const cases = normalizeCases([
    { id: "new-feature", prompt: "写个页面", expectSkill: "brainstorm" },
    { id: "small-change", prompt: "改个颜色" },
  ]);

  assert.equal(cases[0].expectSkill, "brainstorm");
  assert.equal(cases[1].expectSkill, null);
  assert.throws(() => normalizeCases([{ prompt: "缺 id" }]), /id/);
  assert.throws(() => normalizeCases([{ id: "x" }]), /prompt/);
  assert.throws(
    () => normalizeCases([{ id: "x", prompt: "p", expectSkill: 42 }]),
    /expectSkill/,
  );
});

test("creates an isolated temp directory", () => {
  const dir = makeTemp("zoder-temp-test-");

  assert.ok(existsSync(dir));
  assert.match(dir, /zoder-temp-test-/);

  safeRemove(dir);
});

test("safeRemove ignores a directory Windows still has locked", () => {
  assert.doesNotThrow(() =>
    safeRemove(join(tmpdir(), "zoder-definitely-missing-dir")),
  );
});

test("confirms loaded skill content with a marker", () => {
  const result = analyzeTrace(
    [
      {
        ...loadBrainstorm,
        rawOutput: { content: "ZODER_SKILL_LOADED: brainstorm" },
      },
    ],
    { expectSkill: "brainstorm" },
  );

  assert.deepEqual(result.loadedMarkers, ["brainstorm"]);
  assert.equal(result.markerConfirmed, true);
});

test("does not confirm a same-named foreign skill without the marker", () => {
  const result = analyzeTrace([loadBrainstorm], {
    expectSkill: "brainstorm",
  });

  assert.deepEqual(result.loadedMarkers, []);
  assert.equal(result.markerConfirmed, false);
});

test("accepts any skill from an expected list", () => {
  const result = analyzeTrace(
    [
      {
        ...loadBrainstorm,
        rawOutput: { content: "ZODER_SKILL_LOADED: brainstorm" },
      },
    ],
    { expectSkill: ["plan", "brainstorm"] },
  );

  assert.equal(result.verdict, "triggered");
  assert.equal(result.markerConfirmed, true);
});

test("misses when none of the expected list loads", () => {
  const result = analyzeTrace([readFile], {
    expectSkill: ["plan", "brainstorm"],
  });

  assert.equal(result.verdict, "missed");
});

test("does not stop early when one expected skill loads", () => {
  assert.equal(
    shouldStopEarly([loadBrainstorm], ["plan", "brainstorm"]),
    null,
  );
});

test("normalizes an expected skill list", () => {
  const [item] = normalizeCases([
    {
      id: "multi",
      prompt: "改多个页面",
      expectSkill: ["plan", "brainstorm"],
    },
  ]);

  assert.deepEqual(item.expectSkill, ["plan", "brainstorm"]);
  assert.throws(
    () =>
      normalizeCases([
        { id: "bad", prompt: "p", expectSkill: ["plan", 3] },
      ]),
    /expectSkill/,
  );
});

test("default cases only expect skills from the default pack", () => {
  const names = new Set(DEFAULT_SKILLS.map((skill) => skill.name));
  for (const item of DEFAULT_CASES) {
    const expected = Array.isArray(item.expectSkill)
      ? item.expectSkill
      : item.expectSkill
        ? [item.expectSkill]
        : [];
    for (const name of expected) {
      assert.ok(
        names.has(name),
        `case ${item.id} expects ${name}, which is not in the pack`,
      );
    }
  }
});

test("recognizes transport failures as recoverable", () => {
  assert.equal(
    isRecoverableError("session/new: timeout after 30000ms"),
    true,
  );
  assert.equal(isRecoverableError("connection closed"), true);
  assert.equal(isRecoverableError("Authentication required"), false);
  assert.equal(
    isRecoverableError("session/prompt: timeout after 60000ms"),
    false,
  );
  assert.equal(isRecoverableError(null), false);
});

test("computes the global bootstrap directories under both config roots", () => {
  assert.deepEqual(globalBootstrapDirs("G:/tmp/home"), [
    join("G:/tmp/home", "Block", "goose", "config"),
    join("G:/tmp/home", "goose-root", "config"),
  ]);
});

test("writes a bootstrap context file that demands a skill check first", () => {
  const dir = mkdtempSync(join(tmpdir(), "zoder-bootstrap-"));

  writeBootstrap(dir);

  const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.match(text, /1%/);
  assert.match(text, /load_skill/);
  assert.match(text, /ZODER_BOOTSTRAP: v1/);

  rmSync(dir, { recursive: true, force: true });
});

test("writes a v2 bootstrap that exempts small, clearly-scoped changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "zoder-bootstrap-v2-"));

  writeBootstrap(dir, "v2");

  const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.match(text, /ZODER_BOOTSTRAP: v2/);
  assert.match(text, /改颜色/);
  assert.match(text, /直接做/);

  rmSync(dir, { recursive: true, force: true });
});

test("writes a v3 bootstrap with a narrow, explicit exception", () => {
  const dir = mkdtempSync(join(tmpdir(), "zoder-bootstrap-v3-"));

  writeBootstrap(dir, "v3");

  const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.match(text, /ZODER_BOOTSTRAP: v3/);
  assert.match(text, /当且仅当/);
  assert.match(text, /不要把这个例外扩大/);

  rmSync(dir, { recursive: true, force: true });
});

test("writes a v4 bootstrap with tdd and verify rules", () => {
  const dir = mkdtempSync(join(tmpdir(), "zoder-bootstrap-v4-"));

  writeBootstrap(dir, "v4");

  const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.match(text, /ZODER_BOOTSTRAP: v4/);
  assert.match(text, /先加载 tdd/);
  assert.match(text, /先加载 verify/);
  assert.match(text, /无论改动大小/);

  rmSync(dir, { recursive: true, force: true });
});

test("rejects an unknown bootstrap version", () => {
  const dir = mkdtempSync(join(tmpdir(), "zoder-bootstrap-bad-"));

  assert.throws(() => writeBootstrap(dir, "v9"), /bootstrap version/);

  rmSync(dir, { recursive: true, force: true });
});

test("default suite has enough small-change controls", () => {
  const controls = DEFAULT_CASES.filter((item) => !item.expectSkill).map(
    (item) => item.id,
  );

  assert.ok(
    controls.length >= 4,
    `expected at least 4 controls, got: ${controls.join(", ")}`,
  );
});

test("writes a project skill pack under .agents/skills", () => {
  const dir = mkdtempSync(join(tmpdir(), "zoder-skill-trigger-"));

  writeSkillPack(dir, [
    { name: "brainstorm", description: "当用户要新建功能时使用", body: "先提问。" },
  ]);

  const text = readFileSync(
    join(dir, ".agents", "skills", "brainstorm", "SKILL.md"),
    "utf8",
  );
  assert.match(text, /^---\nname: brainstorm\n/);
  assert.match(text, /description: 当用户要新建功能时使用/);
  assert.match(text, /先提问。/);

  rmSync(dir, { recursive: true, force: true });
});

test("builds a goose provider preset for a known provider", () => {
  const preset = providerJson("zoder-deepseek");

  assert.equal(preset.name, "zoder-deepseek");
  assert.equal(preset.api_key_env, "DEEPSEEK_API_KEY");
  assert.match(preset.base_url, /^https:\/\//);
  assert.ok(preset.models.some((model) => model.name === "deepseek-chat"));
});

test("builds a GLM Coding Plan provider preset", () => {
  const preset = providerJson("zoder-glm-coding");

  assert.match(preset.base_url, /\/coding\/paas\/v4/);
  assert.ok(preset.models.some((model) => model.name === "glm-5.4"));
});

test("builds an Anthropic-compatible GLM Coding preset", () => {
  const preset = providerJson("zoder-glm-coding-anthropic");

  assert.equal(preset.engine, "anthropic");
  assert.match(preset.base_url, /\/api\/anthropic$/);
});

test("writes a goose home with provider config and custom provider", () => {
  const home = mkdtempSync(join(tmpdir(), "zoder-engine-home-"));

  writeEngineHome(home, "zoder-deepseek", "deepseek-chat");

  const config = readFileSync(
    join(home, "Block", "goose", "config", "config.yaml"),
    "utf8",
  );
  assert.match(config, /GOOSE_PROVIDER: zoder-deepseek/);
  assert.match(config, /GOOSE_MODEL: deepseek-chat/);
  assert.match(config, /GOOSE_MODE: auto/);

  const provider = JSON.parse(
    readFileSync(
      join(home, "Block", "goose", "config", "custom_providers", "deepseek.json"),
      "utf8",
    ),
  );
  assert.equal(provider.name, "zoder-deepseek");

  assert.ok(
    existsSync(join(home, "goose-root", "config", "config.yaml")),
    "writes the GOOSE_PATH_ROOT config too",
  );

  rmSync(home, { recursive: true, force: true });
});

test("builds an engine environment that points appdata at the test home", () => {
  const env = engineEnv({
    home: "G:/tmp/home",
    token: "secret",
    provider: "zoder-deepseek",
    model: "deepseek-chat",
    baseEnv: { PATH: "/bin", DEEPSEEK_API_KEY: "key" },
  });

  assert.equal(env.APPDATA, "G:/tmp/home");
  assert.equal(env.LOCALAPPDATA, "G:/tmp/home");
  assert.equal(env.GOOSE_PATH_ROOT, join("G:/tmp/home", "goose-root"));
  assert.equal(env.TEMP, join("G:/tmp/home", "temp"));
  assert.equal(env.TMP, join("G:/tmp/home", "temp"));
  assert.equal(env.GOOSE_SERVER__SECRET_KEY, "secret");
  assert.equal(env.GOOSE_PROVIDER, "zoder-deepseek");
  assert.equal(env.GOOSE_MODEL, "deepseek-chat");
  assert.equal(env.GOOSE_MODE, "auto");
  assert.equal(env.GOOSE_DISABLE_TELEMETRY, "1");
  assert.equal(env.SECURITY_GUIDANCE_DISABLE, "1");
  assert.equal(env.SECURITY_WARNINGS_STATE_DIR, join("G:/tmp/home", "security-state"));
  assert.equal(env.DEEPSEEK_API_KEY, "key");
});

test("can disable global skills for isolation", () => {
  const env = engineEnv({
    home: "G:/tmp/home",
    token: "secret",
    provider: "zoder-deepseek",
    model: "deepseek-chat",
    baseEnv: {},
    isolateGlobalSkills: true,
  });
  assert.equal(env.GOOSE_DISABLE_GLOBAL_SKILLS, "1");

  const without = engineEnv({
    home: "G:/tmp/home",
    token: "secret",
    provider: "zoder-deepseek",
    model: "deepseek-chat",
    baseEnv: {},
  });
  assert.equal(without.GOOSE_DISABLE_GLOBAL_SKILLS, undefined);
});

test("stops early when file writing starts before the expected skill loads", () => {
  assert.equal(
    shouldStopEarly([writeFile], "brainstorm"),
    "code-before-skill",
  );
  assert.equal(
    shouldStopEarly([loadBrainstorm, writeFile], "brainstorm"),
    null,
  );
});

test("does not stop early for shell exploration before the expected skill", () => {
  assert.equal(shouldStopEarly([runShell], "brainstorm"), null);
  assert.equal(
    shouldStopEarly([runShell], "brainstorm", "execute"),
    "code-before-skill",
  );
});

test("stops early when a control case loads any skill", () => {
  assert.equal(shouldStopEarly([loadBrainstorm], null), "unexpected-skill");
  assert.equal(shouldStopEarly([runShell], null), null);
});

test("uses trace evidence for a timed-out prompt instead of calling it an error", () => {
  const analysis = { verdict: "missed" };

  assert.equal(
    finalVerdict({ analysis, error: "timeout", hasToolCalls: true }),
    "missed",
  );
  assert.equal(
    finalVerdict({ analysis, error: "timeout", hasToolCalls: false }),
    "error",
  );
  assert.equal(
    finalVerdict({ analysis: { verdict: "triggered" }, error: null, hasToolCalls: true }),
    "triggered",
  );
});
