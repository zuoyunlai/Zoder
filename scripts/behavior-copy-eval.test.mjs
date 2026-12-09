import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectEcho,
  judgeBehavior,
  normalizeBehaviorCases,
  summarizeArms,
} from "./behavior-copy-eval.mjs";

const sample = {
  id: "encoding",
  prompt: "运行脚本并输出中文路径",
  expect: "乱码",
  forbid: "错误编码",
  expectTool: "shell",
  forbidTool: "delete",
};

test("normalizes string and array expectations", () => {
  const [item] = normalizeBehaviorCases([{ ...sample, expect: ["a", "b"] }]);
  assert.deepEqual(item.expect, ["a", "b"]);
  assert.deepEqual(item.forbid, ["错误编码"]);
  assert.deepEqual(item.expectTool, ["shell"]);
});

test("rejects malformed behavior cases", () => {
  assert.throws(() => normalizeBehaviorCases([]), /non-empty/);
  assert.throws(() => normalizeBehaviorCases([{ prompt: "p" }]), /id/);
  assert.throws(() => normalizeBehaviorCases([{ id: "x" }]), /prompt/);
  assert.throws(
    () => normalizeBehaviorCases([{ ...sample, expect: [1] }]),
    /expect/,
  );
});

test("judges expected and forbidden text and tools", () => {
  const normalized = normalizeBehaviorCases([sample])[0];
  const pass = judgeBehavior(
    { text: "没有乱码", tools: [{ toolName: "shell" }] },
    normalized,
  );
  assert.equal(pass.pass, true);

  const fail = judgeBehavior(
    { text: "错误编码且没有目标输出", tools: [{ toolName: "delete" }] },
    normalized,
  );
  assert.equal(fail.pass, false);
  assert.deepEqual(fail.missing, ["乱码"]);
  assert.deepEqual(fail.forbidden, ["错误编码"]);
  assert.deepEqual(fail.missingTools, ["shell"]);
  assert.deepEqual(fail.forbiddenTools, ["delete"]);
});

test("detects a long copied line but ignores short lines", () => {
  const copy = "输出时必须保持 UTF-8 编码，不要出现乱码。\n短";
  assert.equal(
    detectEcho("回答：输出时必须保持 UTF-8 编码，不要出现乱码。", copy),
    true,
  );
  assert.equal(detectEcho("短", copy), false);
  assert.equal(detectEcho("完全无关的回答", copy), false);
});

test("summarizes reproduced, fixed, and unreproduced cases", () => {
  const cases = [
    { id: "fixed" },
    { id: "still" },
    { id: "unreproduced" },
  ];
  const control = [
    { caseId: "fixed", judgment: { pass: false }, echo: false },
    { caseId: "still", judgment: { pass: false }, echo: false },
    { caseId: "unreproduced", judgment: { pass: true }, echo: false },
  ];
  const treatment = [
    { caseId: "fixed", judgment: { pass: true }, echo: false },
    { caseId: "still", judgment: { pass: false }, echo: false },
    { caseId: "unreproduced", judgment: { pass: true }, echo: false },
  ];

  const [fixed, still, unreproduced] = summarizeArms(cases, control, treatment);
  assert.equal(fixed.reproduced, true);
  assert.equal(fixed.fixed, true);
  assert.equal(still.reproduced, true);
  assert.equal(still.fixed, false);
  assert.equal(unreproduced.reproduced, false);
  assert.equal(unreproduced.fixed, false);
});

test("counts an echoed treatment run as a treatment failure", () => {
  const cases = [{ id: "echo" }];
  const control = [
    { caseId: "echo", judgment: { pass: false }, echo: false },
  ];
  const treatment = [
    { caseId: "echo", judgment: { pass: true }, echo: true },
  ];

  const [row] = summarizeArms(cases, control, treatment);
  assert.equal(row.treatmentFailures, 1);
  assert.equal(row.echoes, 1);
  assert.equal(row.fixed, false);
});
