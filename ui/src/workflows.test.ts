import { describe, expect, it } from "vitest";
import {
  advanceRun,
  cancelRun,
  currentStep,
  interpolate,
  parseWorkflow,
  pauseRun,
  requiredInputs,
  resumeRun,
  startRun,
  stepText,
} from "./workflows";

const yaml = `id: review
title: 代码审查
description: 分步审查
inputs:
  path: string
steps:
  - id: read
    type: prompt
    text: 审查 {{ inputs.path }}
  - id: ask
    type: gate
    text: 是否应用修改？
  - id: finish
    type: command
    text: /review done
`;

describe("workflows", () => {
  it("parses the YAML subset", () => {
    const workflow = parseWorkflow(yaml);

    expect(workflow.id).toBe("review");
    expect(workflow.inputs).toEqual({ path: "string" });
    expect(workflow.steps.map((step) => step.id)).toEqual([
      "read",
      "ask",
      "finish",
    ]);
  });

  it("parses JSON and rejects invalid definitions", () => {
    const workflow = parseWorkflow(
      JSON.stringify({
        id: "json",
        title: "JSON",
        steps: [{ id: "one", type: "prompt", text: "hello" }],
      }),
    );
    expect(workflow.steps).toHaveLength(1);

    expect(() =>
      parseWorkflow('{"id":"x","title":"X","steps":[]}'),
    ).toThrow(/至少需要一个步骤/);
    expect(() =>
      parseWorkflow(
        '{"id":"x","title":"X","steps":[{"id":"a","type":"shell","text":"x"}]}',
      ),
    ).toThrow(/type/);
  });

  it("supports block scalars and anchors", () => {
    const workflow = parseWorkflow(`id: full
title: 完整 YAML
inputs:
  path: string
steps:
  - id: read
    type: prompt
    text: |
      第一行
      第二行 {{ inputs.path }}
  - id: ask
    type: gate
    text: &ask 是否继续？
  - id: again
    type: gate
    text: *ask
`);

    expect(workflow.steps[0].text).toContain("第二行");
    expect(workflow.steps[2].text).toBe("是否继续？");
  });

  it("finds and fills required inputs", () => {
    const workflow = parseWorkflow(yaml);
    expect(requiredInputs(workflow)).toEqual(["path"]);
    expect(interpolate("审查 {{ inputs.path }}", { path: "src" })).toBe(
      "审查 src",
    );
    expect(interpolate("审查 {{ inputs.path }}", {})).toBe(
      "审查 {{ inputs.path }}",
    );
  });

  it("starts, advances and completes a run", () => {
    const workflow = parseWorkflow(yaml);
    expect(() => startRun(workflow, {})).toThrow(/缺少输入/);

    let run = startRun(workflow, { path: "src" });
    expect(currentStep(workflow, run)?.id).toBe("read");
    expect(stepText(workflow, run)).toBe("审查 src");

    run = advanceRun(workflow, run, undefined, "looks good");
    expect(run.outputs.read).toBe("looks good");
    expect(currentStep(workflow, run)?.id).toBe("ask");

    expect(() => advanceRun(workflow, run)).toThrow(/gate/);
    run = advanceRun(workflow, run, "approve");
    expect(currentStep(workflow, run)?.id).toBe("finish");

    run = advanceRun(workflow, run);
    expect(run.status).toBe("completed");
    expect(currentStep(workflow, run)).toBeNull();
  });

  it("cancels when a gate is rejected and supports pause/resume", () => {
    const workflow = parseWorkflow(yaml);
    let run = startRun(workflow, { path: "src" });
    run = pauseRun(run);
    expect(run.status).toBe("paused");
    run = resumeRun(run);
    expect(run.status).toBe("running");

    run = advanceRun(workflow, run);
    run = advanceRun(workflow, run, "reject");
    expect(run.status).toBe("cancelled");
    expect(cancelRun(run).status).toBe("cancelled");
  });
});
