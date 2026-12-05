import { describe, expect, it } from "vitest";
import { scheduleNameError } from "./schedules";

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
