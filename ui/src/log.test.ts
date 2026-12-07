import { afterEach, describe, expect, it, vi } from "vitest";
import { logError } from "./log";

const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";

describe("logError", () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  const masked = "*".repeat(token.length);

  afterEach(() => {
    spy.mockClear();
  });

  it("prefixes the scope and redacts tokens from errors", () => {
    logError("store", new Error(`token ${token}`));

    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(line).toContain("[zoder:store]");
    expect(line).toContain(masked);
    expect(line).not.toContain(token);
  });

  it("redacts plain string errors too", () => {
    logError("goose", `failed with ${token}`);

    const line = String(spy.mock.calls[0][0]);
    expect(line).toContain(masked);
    expect(line).not.toContain(token);
  });
});
