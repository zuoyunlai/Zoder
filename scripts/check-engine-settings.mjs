#!/usr/bin/env node
// Validates the shared engine-setting schema and keeps the docs generated from it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = join(root, "ui/src/settings/engine.json");
const i18nPath = join(root, "ui/src/i18n.ts");
const agentPath = join(root, "ui/src/components/settings/AgentSettings.tsx");
const rustPath = join(root, "apps/desktop/src-tauri/src/engine_settings.rs");
const docPath = join(root, "docs/engine-settings.md");

const TYPES = new Set(["int", "number", "bool", "enum", "url", "string"]);
const GROUPS = new Set(["context", "tools", "timeouts", "typesafe"]);
const ROLES = new Set(["auto-effort", "tool-pair"]);

export function validateSchema(schema) {
  const failures = [];
  const fail = (message) => failures.push(message);

  if (!Number.isInteger(schema?.version) || schema.version <= 0) {
    fail("version must be a positive integer");
  }

  const settings = schema?.settings;
  if (!Array.isArray(settings) || settings.length === 0) {
    fail("settings must be a non-empty array");
    return failures;
  }

  const keys = new Set();
  const fields = new Set();
  const roles = new Set();

  for (const def of settings) {
    const name = def.key || "(missing key)";
    for (const property of ["key", "field", "type", "label", "group", "introduced"]) {
      if (typeof def[property] !== "string" || !def[property].trim()) {
        fail(`${name}: missing ${property}`);
      }
    }
    if (typeof def.default !== "string") {
      fail(`${name}: default must be a string`);
    }
    if (def.key && keys.has(def.key)) fail(`duplicate key ${def.key}`);
    if (def.field && fields.has(def.field)) fail(`duplicate field ${def.field}`);
    if (def.key) keys.add(def.key);
    if (def.field) fields.add(def.field);

    if (def.type && !TYPES.has(def.type)) fail(`${name}: unknown type ${def.type}`);
    if (def.group && !GROUPS.has(def.group)) fail(`${name}: unknown group ${def.group}`);
    if (
      def.introduced &&
      !/^\d+\.\d+\.\d+$/.test(def.introduced)
    ) {
      fail(`${name}: introduced must look like 0.1.0`);
    }

    if (def.type === "enum") {
      if (!Array.isArray(def.values) || def.values.length === 0) {
        fail(`${name}: enum needs values`);
      } else if (def.values.some((value) => typeof value !== "string")) {
        fail(`${name}: enum values must be strings`);
      }
    } else {
      if (def.values !== undefined) fail(`${name}: values is only valid for enum`);
      if (def.valueLabels !== undefined) fail(`${name}: valueLabels is only valid for enum`);
    }

    if (def.type === "enum" && def.valueLabels) {
      const values = new Set(def.values ?? []);
      for (const value of Object.keys(def.valueLabels)) {
        if (!values.has(value)) fail(`${name}: valueLabels has unknown value ${value}`);
      }
    }

    if (def.min !== undefined && def.type !== "int") {
      fail(`${name}: min is only valid for int`);
    }
    if (def.min !== undefined && (!Number.isInteger(def.min) || def.min < 0)) {
      fail(`${name}: min must be a non-negative integer`);
    }
    if (def.minExclusive !== undefined && def.type !== "number") {
      fail(`${name}: minExclusive is only valid for number`);
    }
    if (def.max !== undefined && def.type !== "number") {
      fail(`${name}: max is only valid for number`);
    }
    if (def.format !== undefined && (def.format !== "percent" || def.type !== "number")) {
      fail(`${name}: format percent is only valid for number`);
    }

    validateDefault(def, fail);

    if (def.dependsOn !== undefined) {
      if (typeof def.dependsOn !== "string") {
        fail(`${name}: dependsOn must be a string`);
      } else if (def.dependsOn === def.key) {
        fail(`${name}: dependsOn must not point at itself`);
      } else {
        const dependency = settings.find((other) => other.key === def.dependsOn);
        if (!dependency) {
          fail(`${name}: dependsOn ${def.dependsOn} is not in the schema`);
        } else if (dependency.type !== "bool") {
          fail(`${name}: dependsOn ${def.dependsOn} must be a bool`);
        }
      }
    }
    if (def.clearWhenDisabled !== undefined && !def.dependsOn) {
      fail(`${name}: clearWhenDisabled requires dependsOn`);
    }

    if (def.role !== undefined) {
      if (!ROLES.has(def.role)) fail(`${name}: unknown role ${def.role}`);
      if (roles.has(def.role)) fail(`${name}: duplicate role ${def.role}`);
      roles.add(def.role);
      if (def.type !== "bool") fail(`${name}: role ${def.role} must be bool`);
    }
  }

  return failures;
}

function validateDefault(def, fail) {
  const name = def.key || "(missing key)";
  const value = def.default;
  if (typeof value !== "string" || value.trim() === "") return;
  const trimmed = value.trim();

  if (def.type === "bool" && !["true", "false", "1", "0"].includes(trimmed)) {
    fail(`${name}: default ${trimmed} is not a bool`);
  }
  if (def.type === "int") {
    if (!/^\d+$/.test(trimmed)) {
      fail(`${name}: default ${trimmed} is not an int`);
    } else if (def.min !== undefined && Number(trimmed) < def.min) {
      fail(`${name}: default ${trimmed} violates min ${def.min}`);
    }
  }
  if (def.type === "number") {
    const number = Number(trimmed);
    if (!Number.isFinite(number)) {
      fail(`${name}: default ${trimmed} is not a number`);
    } else if (def.minExclusive !== undefined && number <= def.minExclusive) {
      fail(`${name}: default ${trimmed} violates minExclusive ${def.minExclusive}`);
    } else if (def.max !== undefined && number > def.max) {
      fail(`${name}: default ${trimmed} violates max ${def.max}`);
    }
  }
  if (def.type === "url" && !/^https?:\/\//.test(trimmed)) {
    fail(`${name}: default ${trimmed} is not an http(s) URL`);
  }
  if (def.type === "enum" && !(def.values ?? []).includes(trimmed)) {
    fail(`${name}: default ${trimmed} is not one of the enum values`);
  }
}

export function renderDoc(settings) {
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

export function docMatches(current, expected) {
  return current.replace(/\r\n/g, "\n") === expected;
}

function main() {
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
  failures.push(...validateSchema(schema));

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

  const expectedDoc = renderDoc(settings);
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
    if (current && !docMatches(current, expectedDoc)) {
      fail("docs/engine-settings.md is stale; run this script with --write");
    }
  }

  if (failures.length > 0) {
    for (const message of failures) console.error(`- ${message}`);
    process.exit(1);
  }

  console.log(`engine settings OK (${settings.length} keys)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
