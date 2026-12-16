import { describe, expect, it } from "vitest";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("keeps plain error messages unchanged", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
  });

  it("appends JSON-RPC error data so backend reasons stay visible", () => {
    const error = Object.assign(new Error("Invalid params"), {
      data: "Schedule name must use only alphanumeric characters",
    });
    expect(errorMessage(error)).toBe(
      "Invalid params: Schedule name must use only alphanumeric characters",
    );
  });

  it("stringifies non-Error values", () => {
    expect(errorMessage("offline")).toBe("offline");
  });

  it("shows a Chinese hint for credits-exhausted prompt errors", () => {
    const error = Object.assign(
      new Error(
        "Please check your account with your provider to add more credits, then resend your message to continue.",
      ),
      { data: { reason: "credits_exhausted" } },
    );
    expect(errorMessage(error)).toBe(
      "模型服务额度不足，请确认服务商账户余额后重新发送。",
    );
  });

  it("maps credits errors even when only the message matches", () => {
    expect(
      errorMessage(new Error("Insufficient Balance (request_id: 123)")),
    ).toBe("模型服务额度不足，请确认服务商账户余额后重新发送。");
  });

  it("drops the generic turn_failed JSON and keeps the provider message", () => {
    const error = Object.assign(
      new Error("model produced an empty response"),
      { code: -32603, data: { reason: "turn_failed" } },
    );
    expect(errorMessage(error)).toBe("model produced an empty response");
  });

  it("falls back to a Chinese hint for empty failed turns", () => {
    const error = Object.assign(new Error(""), {
      code: -32603,
      data: { reason: "turn_failed" },
    });
    expect(errorMessage(error)).toBe("本轮处理失败，请稍后重试。");
  });

  it("maps authentication-required errors to a Chinese hint", () => {
    const error = Object.assign(new Error("Authentication required"), {
      code: -32000,
      data: { reason: "turn_failed" },
    });
    expect(errorMessage(error)).toBe(
      "需要登录模型服务商，请检查设置中的 API Key 与账户状态后重试。",
    );
  });

  it("keeps other -32000 server errors unchanged", () => {
    const error = Object.assign(new Error("backend exploded"), {
      code: -32000,
    });
    expect(errorMessage(error)).toBe("backend exploded");
  });

  it("maps common provider limit errors", () => {
    expect(
      errorMessage(new Error("Rate limit exceeded, please retry later")),
    ).toBe("模型服务请求过于频繁（被限流），请稍后重试。");
    expect(
      errorMessage(
        new Error("This model's maximum context length is 128000 tokens"),
      ),
    ).toBe("输入超出模型上下文上限，请压缩上下文或减少附件后重试。");
    expect(errorMessage(new Error("Network error: connection refused"))).toBe(
      "网络连接异常，请检查网络后重试。",
    );
  });
});
