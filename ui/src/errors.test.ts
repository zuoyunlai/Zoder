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
});
