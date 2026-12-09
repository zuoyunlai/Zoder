#!/usr/bin/env node
// A/B evaluation for model-visible copy: control arm without the copy, treatment arm with it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AcpClient,
  PROVIDER_PRESETS,
  assistantText,
  defaultEngineBin,
  initializeClient,
  isRecoverableError,
  makeTemp,
  safeRemove,
  startEngine,
  toolSummary,
  writeEngineHome,
} from "./skill-trigger-eval.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIN_ECHO_LINE = 20;

function stringList(value, id, field) {
  if (value === undefined) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((item) => {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error(`${id}: ${field} must contain non-empty strings`);
    }
    return item.trim();
  });
}

export function normalizeBehaviorCases(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("cases must be a non-empty array");
  }
  return raw.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`case ${index + 1}: expected an object`);
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const prompt = typeof item.prompt === "string" ? item.prompt.trim() : "";
    if (!id) throw new Error(`case ${index + 1}: missing id`);
    if (!prompt) throw new Error(`${id}: missing prompt`);
    return {
      id,
      prompt,
      expect: stringList(item.expect, id, "expect"),
      forbid: stringList(item.forbid, id, "forbid"),
      expectTool: stringList(item.expectTool, id, "expectTool"),
      forbidTool: stringList(item.forbidTool, id, "forbidTool"),
    };
  });
}

function includesText(haystack, needle) {
  return haystack.includes(needle.toLowerCase());
}

export function judgeBehavior(result, testCase) {
  const text = String(result.text ?? "").toLowerCase();
  const tools = new Set(
    (result.tools ?? []).map((tool) => String(tool.toolName ?? "").toLowerCase()),
  );
  const missing = testCase.expect.filter((value) => !includesText(text, value));
  const forbidden = testCase.forbid.filter((value) => includesText(text, value));
  const missingTools = testCase.expectTool.filter(
    (value) => !tools.has(value.toLowerCase()),
  );
  const forbiddenTools = testCase.forbidTool.filter((value) =>
    tools.has(value.toLowerCase()),
  );
  return {
    pass:
      missing.length === 0 &&
      forbidden.length === 0 &&
      missingTools.length === 0 &&
      forbiddenTools.length === 0,
    missing,
    forbidden,
    missingTools,
    forbiddenTools,
  };
}

export function detectEcho(text, copy) {
  const haystack = String(text ?? "").toLowerCase();
  return copy
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim().toLowerCase())
    .filter((line) => line.length >= MIN_ECHO_LINE)
    .some((line) => haystack.includes(line));
}

export function summarizeArms(cases, control, treatment) {
  return cases.map((testCase) => {
    const controlRuns = control.filter((run) => run.caseId === testCase.id);
    const treatmentRuns = treatment.filter((run) => run.caseId === testCase.id);
    const controlFailures = controlRuns.filter((run) => !run.judgment.pass).length;
    const treatmentFailures = treatmentRuns.filter(
      (run) => !run.judgment.pass || run.echo,
    ).length;
    const echoes = treatmentRuns.filter((run) => run.echo).length;
    return {
      id: testCase.id,
      reps: controlRuns.length,
      controlFailures,
      treatmentFailures,
      echoes,
      reproduced: controlFailures > 0,
      fixed: controlFailures > 0 && treatmentFailures === 0,
    };
  });
}

async function runBehaviorCase({ client, testCase, rep, copy, timeoutMs }) {
  const workspace = makeTemp("zoder-copy-case-");
  if (copy) {
    writeFileSync(join(workspace, "AGENTS.md"), copy, "utf8");
  }
  const updates = [];
  let sessionId = null;
  let error = null;
  client.updateHandler = (update, params) => {
    if (!update) return;
    if (sessionId && params?.sessionId && params.sessionId !== sessionId) return;
    updates.push(update);
  };
  try {
    const created = await client.request(
      "session/new",
      { cwd: workspace, mcpServers: [] },
      30000,
    );
    sessionId = created.sessionId;
    await client.request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: testCase.prompt }] },
      timeoutMs,
    );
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
  const text = assistantText(updates);
  const tools = toolSummary(updates);
  const result = {
    caseId: testCase.id,
    rep,
    text,
    tools,
    error,
  };
  result.judgment = judgeBehavior(result, testCase);
  result.echo = copy ? detectEcho(text, copy) : false;
  safeRemove(workspace);
  return result;
}

function parseTarget(value) {
  const separator = value.indexOf(":");
  const provider = separator < 0 ? value : value.slice(0, separator);
  const preset = PROVIDER_PRESETS[provider];
  if (!preset) throw new Error(`unknown provider: ${provider}`);
  const model = separator < 0 ? preset.models[0] : value.slice(separator + 1);
  if (!model) throw new Error(`target has no model: ${value}`);
  return { provider, model, preset };
}

function parseArgs(argv) {
  const options = {
    copy: null,
    cases: null,
    target: null,
    timeoutMs: 60000,
    reps: 5,
    engine: null,
    out: null,
    requireControlFailure: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[index];
    };
    switch (arg) {
      case "--copy":
        options.copy = resolve(value());
        break;
      case "--cases":
        options.cases = resolve(value());
        break;
      case "--target":
        options.target = value();
        break;
      case "--timeout":
        options.timeoutMs = Number(value()) * 1000;
        break;
      case "--reps":
        options.reps = Number(value());
        break;
      case "--engine":
        options.engine = resolve(value());
        break;
      case "--out":
        options.out = resolve(value());
        break;
      case "--require-control-failure":
        options.requireControlFailure = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

async function connect(engineBin, home, provider, model, logPath) {
  const engine = await startEngine({
    engineBin,
    home,
    provider,
    model,
    logPath,
    isolateGlobalSkills: true,
  });
  const client = new AcpClient(
    `ws://127.0.0.1:${engine.port}/acp?token=${encodeURIComponent(engine.token)}`,
  );
  await client.open();
  await initializeClient(client);
  return { engine, client };
}

async function runArm({ arm, engineBin, home, provider, model, cases, copy, reps, timeoutMs, logDir }) {
  let connection = await connect(
    engineBin,
    home,
    provider,
    model,
    join(logDir, `${provider}-${model}-${arm}.log`),
  );
  const results = [];
  try {
    for (let rep = 1; rep <= reps; rep += 1) {
      for (const testCase of cases) {
        let result = await runBehaviorCase({
          client: connection.client,
          testCase,
          rep,
          copy: arm === "treatment" ? copy : null,
          timeoutMs,
        });
        if (result.error && isRecoverableError(result.error)) {
          connection.client.close();
          connection.engine.stop();
          connection = await connect(
            engineBin,
            home,
            provider,
            model,
            join(logDir, `${provider}-${model}-${arm}.log`),
          );
          result = await runBehaviorCase({
            client: connection.client,
            testCase,
            rep,
            copy: arm === "treatment" ? copy : null,
            timeoutMs,
          });
          result.recovered = true;
        }
        results.push(result);
      }
    }
  } finally {
    connection.client.close();
    connection.engine.stop();
  }
  return results;
}

function printSummary(cases, summary) {
  console.log("\ncase                       control fail   treatment fail   echoes   status");
  console.log("---------------------------------------------------------------------------------");
  for (const row of summary) {
    const status = !row.reproduced
      ? "control did not reproduce"
      : row.fixed
        ? "fixed"
        : "still failing";
    console.log(
      `${row.id.padEnd(26)} ${String(row.controlFailures).padStart(3)}/${String(row.reps).padEnd(9)} ${String(row.treatmentFailures).padStart(3)}/${String(row.reps).padEnd(13)} ${String(row.echoes).padStart(4)}   ${status}`,
    );
  }
  const unreproduced = summary.filter((row) => !row.reproduced).length;
  const fixed = summary.filter((row) => row.fixed).length;
  console.log(
    `\nsummary: ${fixed}/${cases.length} fixed, ${unreproduced} not reproduced by the control arm`,
  );
  if (unreproduced > 0) {
    console.log("do not ship the copy for unreproduced cases");
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      "usage: behavior-copy-eval.mjs --copy <file> --cases <file> --target <provider>:<model> [--reps 5] [--timeout 60] [--require-control-failure]",
    );
    return;
  }
  if (!options.copy || !options.cases || !options.target) {
    throw new Error("--copy, --cases and --target are required");
  }
  const copy = readFileSync(options.copy, "utf8").trim();
  if (!copy) throw new Error("copy file is empty");
  const cases = normalizeBehaviorCases(
    JSON.parse(readFileSync(options.cases, "utf8")),
  );
  const { provider, model, preset } = parseTarget(options.target);
  if (!process.env[preset.env]) {
    throw new Error(`${provider}: ${preset.env} is not set`);
  }
  const engineBin = options.engine || defaultEngineBin();
  const outDir = join(ROOT, "eval", "behavior-copy-results");
  const logDir = join(outDir, "logs");
  mkdirSync(logDir, { recursive: true });

  const home = makeTemp("zoder-copy-home-");
  writeEngineHome(home, provider, model);
  let control;
  let treatment;
  try {
    console.log(`target: ${provider}/${model} | reps: ${options.reps}`);
    control = await runArm({
      arm: "control",
      engineBin,
      home,
      provider,
      model,
      cases,
      copy,
      reps: options.reps,
      timeoutMs: options.timeoutMs,
      logDir,
    });
    treatment = await runArm({
      arm: "treatment",
      engineBin,
      home,
      provider,
      model,
      cases,
      copy,
      reps: options.reps,
      timeoutMs: options.timeoutMs,
      logDir,
    });
  } finally {
    safeRemove(home);
  }

  const summary = summarizeArms(cases, control, treatment);
  printSummary(cases, summary);
  const report = {
    startedAt: new Date().toISOString(),
    copyPath: options.copy,
    target: `${provider}:${model}`,
    reps: options.reps,
    cases,
    control,
    treatment,
    summary,
  };
  const outPath =
    options.out ||
    join(
      outDir,
      `behavior-copy-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
    );
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`\nreport: ${outPath}`);

  if (
    options.requireControlFailure &&
    summary.some((row) => !row.reproduced)
  ) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error?.stack ?? String(error));
    process.exit(1);
  });
}
