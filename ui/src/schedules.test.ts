import { describe, expect, it } from "vitest";
import { describeCron, scheduleNameError } from "./schedules";

function t(
  text: string,
  params?: Record<string, string | number>,
): string {
  return text.replace(/\{(\w+)\}/g, (_, key: string) =>
    String(params?.[key] ?? `{${key}}`),
  );
}

describe("describeCron", () => {
  it("describes common schedules", () => {
    expect(describeCron("* * * * *", t)).toBe("每分钟");
    expect(describeCron("*/15 * * * *", t)).toBe("每 15 分钟");
    expect(describeCron("0 * * * *", t)).toBe("每小时");
    expect(describeCron("30 * * * *", t)).toBe("每小时第 30 分钟");
    expect(describeCron("0 9 * * *", t)).toBe("每天 09:00");
    expect(describeCron("0 9 * * 1-5", t)).toBe("工作日 09:00");
    expect(describeCron("0 9 * * 1", t)).toBe("每周一 09:00");
    expect(describeCron("0 9 * * 0", t)).toBe("每周日 09:00");
    expect(describeCron("0 9 1 * *", t)).toBe("每月 1 日 09:00");
  });

  it("ignores unsupported expressions", () => {
    expect(describeCron("0 9 * 6 *", t)).toBe("");
    expect(describeCron("0 9 * *", t)).toBe("");
    expect(describeCron("61 * * * *", t)).toBe("");
    expect(describeCron("*/0 * * * *", t)).toBe("");
  });
});

describe("scheduleNameError", () => {
  it("accepts Chinese names and full-width punctuation", () => {
    expect(scheduleNameError("每日代码巡检")).toBeNull();
    expect(scheduleNameError("巡检（每日）")).toBeNull();
    expect(scheduleNameError("nightly build-2")).toBeNull();
  });

  it("rejects file-name characters", () => {
    expect(scheduleNameError("a/b")).toMatch(/不能包含/);
    expect(scheduleNameError("a:b")).toMatch(/不能包含/);
    expect(scheduleNameError("a?b")).toMatch(/不能包含/);
  });

  it("rejects reserved device names", () => {
    expect(scheduleNameError("CON")).toMatch(/保留名称/);
    expect(scheduleNameError("com1")).toMatch(/保留名称/);
  });

  it("rejects names ending in a dot or space", () => {
    expect(scheduleNameError("巡检.")).toMatch(/句点或空格/);
    expect(scheduleNameError("巡检 ")).toMatch(/句点或空格/);
  });

  it("rejects empty names", () => {
    expect(scheduleNameError("")).toMatch(/不能为空/);
  });
});
