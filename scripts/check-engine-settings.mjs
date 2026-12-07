#!/usr/bin/env node
// Validates the shared engine-setting schema and keeps the docs generated from it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = join(root, "ui/src/settings/engine.json");
const i18nPath = join(root, "ui/src/i18n.ts");
const agentPath = join(root, "ui/src/components/settings/AgentSettings.tsx");
const rustPath = join(root, "apps/desktop/src-tauri/src/engine_settings.rs");
const docPath = join(root, "docs/engine-settings.md");

const failures = [];
const fail = (message) => failures.push(message);

let schema;
try {
  schema = JSON.parse(readFileSync(schemaPath, "utf8"));
} catch (error) {
  console.error(`engine.json is not valid JSON: ${error.message}`);
  process.exit(1);
}

const settings = schema.settings ?? [];
const keys = new Set();
const fields = new Set();
const types = new Set(["int", "number", "bool", "enum", "url", "string"]);
const groups = new Set(["context", "tools", "timeouts", "typesafe"]);

for (const def of settings) {
  for (const property of ["key", "field", "type", "label", "group"]) {
    if (!def[property]) fail(`${def.key ?? "(missing key)"}: missing ${property}`);
  }
  if (def.key && keys.has(def.key)) fail(`duplicate key ${def.key}`);
  if (def.field && fields.has(def.field)) fail(`duplicate field ${def.field}`);
  if (def.key) keys.add(def.key);
  if (def.field) fields.add(def.field);
  if (def.type && !types.has(def.type)) fail(`${def.key}: unknown type ${def.type}`);
  if (def.group && !groups.has(def.group)) fail(`${def.key}: unknown group ${def.group}`);
  if (def.type === "enum" && (!Array.isArray(def.values) || def.values.length === 0)) {
    fail(`${def.key}: enum needs values`);
  }
  if (def.dependsOn && !settings.some((other) => other.key === def.dependsOn)) {
    fail(`${def.key}: dependsOn ${def.dependsOn} is not in the schema`);
  }
}

const i18n = readFileSync(i18nPath, "utf8");
const translated = new Set(
  [...i18n.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((match) => match[1]),
);
const cjk = /[一-鿿]/;
for (const def of settings) {
  const copy = [def.label, def.desc].filter(Boolean);
  const optional = [
    def.placeholder,
    def.placeholderByStyle?.typesafe,
    def.placeholderByStyle?.openai,
    ...Object.values(def.valueLabels ?? {}),
  ].filter((key) => key && cjk.test(key));
  for (const key of [...copy, ...optional]) {
    if (!translated.has(key)) fail(`${def.key}: missing i18n entry ${JSON.stringify(key)}`);
  }
}

const agent = readFileSync(agentPath, "utf8");
for (const match of agent.matchAll(/"(GOOSE_[A-Z_]+|TYPESAFE_[A-Z_]+)"/g)) {
  fail(`AgentSettings.tsx hard-codes the key ${match[1]}; add it to engine.json instead`);
}

const rust = readFileSync(rustPath, "utf8");
if (!rust.includes('include_str!("../../../../ui/src/settings/engine.json")')) {
  fail("engine_settings.rs does not include the shared engine.json");
}
if (/const SETTING_KEYS\s*:/.test(rust) || /\bSETTING_KEYS\b/.test(rust)) {
  fail("engine_settings.rs still has a hand-written SETTING_KEYS list");
}

function renderDoc() {
  const rows = settings.map((def) => {
    const type =
      def.type === "enum"
        ? `enum (${(def.values ?? []).join(", ")})`
        : def.type;
    const description = (def.desc ?? def.label ?? "").replace(/\|/g, "\\|");
    return `| \`${def.key}\` | \`${def.field}\` | ${type} | ${def.default || "空"} | ${description} | ${def.introduced ?? "—"} |`;
  });
  return [
    "# 引擎设置",
    "",
    "> 由 `ui/src/settings/engine.json` 生成，请勿手改；运行 `node scripts/check-engine-settings.mjs --write` 更新。",
    "",
    "| 键 | 字段 | 类型 | 默认值 | 说明 | 引入版本 |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

const expectedDoc = renderDoc();
if (process.argv.includes("--write")) {
  writeFileSync(docPath, expectedDoc);
  console.log(`wrote ${docPath}`);
} else {
  let current = "";
  try {
    current = readFileSync(docPath, "utf8");
  } catch {
    fail("docs/engine-settings.md is missing; run this script with --write");
  }
  if (current && current !== expectedDoc) {
    fail("docs/engine-settings.md is stale; run this script with --write");
  }
}

if (failures.length > 0) {
  for (const message of failures) console.error(`- ${message}`);
  process.exit(1);
}

console.log(`engine settings OK (${settings.length} keys)`);
