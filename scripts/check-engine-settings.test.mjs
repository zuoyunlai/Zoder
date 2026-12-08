import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { docMatches, validateSchema } from "./check-engine-settings.mjs";

const base = {
  version: 1,
  settings: [
    {
      key: "GOOSE_MAX_TURNS",
      field: "maxTurns",
      type: "int",
      min: 1,
      default: "",
      label: "最大轮次",
      group: "context",
      introduced: "0.1.0",
    },
  ],
};

function withSetting(patch) {
  return {
    version: 1,
    settings: [{ ...base.settings[0], ...patch }],
  };
}

test("accepts the shared engine schema", () => {
  const schema = JSON.parse(
    readFileSync(new URL("../ui/src/settings/engine.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(validateSchema(schema), []);
});

test("rejects an invalid version", () => {
  assert.deepEqual(validateSchema({ ...base, version: 0 }), [
    "version must be a positive integer",
  ]);
});

test("rejects invalid defaults and metadata", () => {
  assert.match(
    validateSchema(withSetting({ default: "0" })).join("\n"),
    /default 0 violates min 1/,
  );
  assert.match(
    validateSchema(withSetting({ introduced: "next" })).join("\n"),
    /introduced must look like 0\.1\.0/,
  );
  assert.match(
    validateSchema(withSetting({ type: "enum", values: ["a"], default: "b" })).join("\n"),
    /default b is not one of the enum values/,
  );
});

test("rejects inconsistent constraints", () => {
  assert.match(
    validateSchema(withSetting({ type: "number", min: 1 })).join("\n"),
    /min is only valid for int/,
  );
  assert.match(
    validateSchema(withSetting({ type: "bool", values: ["true"] })).join("\n"),
    /values is only valid for enum/,
  );
  assert.match(
    validateSchema(withSetting({ type: "enum", values: ["a"], valueLabels: { a: "A", b: "B" } })).join("\n"),
    /valueLabels has unknown value b/,
  );
  assert.match(
    validateSchema(withSetting({ clearWhenDisabled: true })).join("\n"),
    /clearWhenDisabled requires dependsOn/,
  );
});

test("compares generated docs regardless of line endings", () => {
  const expected = "# 引擎设置\n\n| 键 |\n";

  assert.equal(docMatches(expected.replace(/\n/g, "\r\n"), expected), true);
  assert.equal(docMatches(expected, expected), true);
  assert.equal(docMatches(`${expected}extra`, expected), false);
});

test("rejects broken dependencies", () => {
  assert.match(
    validateSchema(withSetting({ dependsOn: "MISSING" })).join("\n"),
    /dependsOn MISSING is not in the schema/,
  );
  assert.match(
    validateSchema(withSetting({ dependsOn: "GOOSE_MAX_TURNS" })).join("\n"),
    /dependsOn must not point at itself/,
  );

  const schema = {
    version: 1,
    settings: [
      base.settings[0],
      {
        key: "TYPESAFE_MODEL",
        field: "typesafeModel",
        type: "string",
        default: "",
        label: "决策模型",
        group: "typesafe",
        dependsOn: "GOOSE_MAX_TURNS",
        introduced: "0.1.1",
      },
    ],
  };
  assert.match(
    validateSchema(schema).join("\n"),
    /dependsOn GOOSE_MAX_TURNS must be a bool/,
  );
});
