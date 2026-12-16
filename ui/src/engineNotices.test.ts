import { describe, expect, it } from "vitest";
import { localizeEngineNotice } from "./engineNotices";

describe("localizeEngineNotice", () => {
  it("localizes compaction notices", () => {
    expect(
      localizeEngineNotice(
        "Exceeded auto-compact threshold of 128k tokens. Performing auto-compaction...",
      ),
    ).toBe("已超过自动压缩阈值（128k tokens），正在压缩上下文…");
    expect(localizeEngineNotice("Compacting the conversation...")).toBe(
      "正在压缩上下文…",
    );
    expect(localizeEngineNotice("Compaction complete")).toBe(
      "上下文压缩完成",
    );
  });

  it("localizes local model loading", () => {
    expect(localizeEngineNotice("Loading local model qwen2.5-coder...")).toBe(
      "正在加载本地模型 qwen2.5-coder…",
    );
  });

  it("localizes goal and grind nudges", () => {
    expect(localizeEngineNotice("Goal: 完成登录页")).toBe("目标：完成登录页");
    expect(localizeEngineNotice("Grind: keep polishing")).toBe(
      "持续目标：keep polishing",
    );
  });

  it("localizes stop hook notices", () => {
    expect(
      localizeEngineNotice("Stop hook `lint` blocked ending this turn."),
    ).toBe("停止钩子「lint」阻止了本轮结束。");
    expect(
      localizeEngineNotice(
        "Stop hooks blocked the turn from ending more than 5 consecutive times — overriding and ending turn to avoid an infinite loop. Set GOOSE_STOP_HOOK_BLOCK_CAP to raise this limit.",
      ),
    ).toBe(
      "停止钩子连续超过 5 次阻止本轮结束，已强制结束以避免死循环。可设置 GOOSE_STOP_HOOK_BLOCK_CAP 提高上限。",
    );
  });

  it("leaves unknown notices untouched", () => {
    expect(localizeEngineNotice("上下文已压缩")).toBe("上下文已压缩");
    expect(localizeEngineNotice("Hook status: running tests")).toBe(
      "Hook status: running tests",
    );
    expect(localizeEngineNotice("Context compacted — earlier messages archived"))
      .toBe("Context compacted — earlier messages archived");
  });
});
