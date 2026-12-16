import { describe, expect, it } from "vitest";
import { safeRequest } from "./connection";

/**
 * FR-007: a goose-only method that the active backend does not implement must
 * degrade to `{ supported: false }` instead of bubbling up as a global error.
 * Only JSON-RPC "Method not found" (`-32601`) qualifies; everything else has
 * to reach the caller unchanged.
 */

const methodNotFound = () =>
  Object.assign(new Error("Method not found"), { code: -32601 });

describe("safeRequest", () => {
  it("passes a successful result through unchanged", async () => {
    const value = { tools: [{ name: "shell" }] };

    await expect(safeRequest(async () => value)).resolves.toEqual({
      supported: true,
      result: value,
    });
  });

  it("keeps the original value identity on success", async () => {
    const value = [1, 2, 3];

    const outcome = await safeRequest(async () => value);

    expect(outcome.supported).toBe(true);
    if (outcome.supported) expect(outcome.result).toBe(value);
  });

  it("maps a -32601 RequestError to { supported: false }", async () => {
    await expect(
      safeRequest(async () => {
        throw methodNotFound();
      }),
    ).resolves.toEqual({ supported: false });
  });

  it("maps a non-Error object carrying code -32601 to { supported: false }", async () => {
    await expect(
      safeRequest(async () => {
        throw { code: -32601, message: "Method not found" };
      }),
    ).resolves.toEqual({ supported: false });
  });

  it("rethrows a server error (-32000) unchanged", async () => {
    const error = Object.assign(new Error("boom"), { code: -32000 });

    await expect(
      safeRequest(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });

  it("rethrows a JSON-RPC cancel (-32800) unchanged", async () => {
    const error = Object.assign(new Error("cancelled"), { code: -32800 });

    await expect(
      safeRequest(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });

  it("rethrows a plain Error unchanged", async () => {
    const error = new Error("socket closed");

    await expect(
      safeRequest(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });

  it("rethrows a non-object rejection unchanged", async () => {
    const thrown = "not an error object";

    await expect(
      safeRequest(async () => {
        throw thrown;
      }),
    ).rejects.toBe(thrown);
  });

  it("rethrows a null rejection as-is", async () => {
    // `typeof null === "object"`, so the null guard — not the typeof guard — is
    // what keeps the property read below from turning this into a TypeError.
    await expect(
      safeRequest(async () => {
        throw null;
      }),
    ).rejects.toBe(null);
  });

  it("rethrows an object without a code unchanged", async () => {
    const thrown = { code: undefined, message: "no rpc code" };

    await expect(
      safeRequest(async () => {
        throw thrown;
      }),
    ).rejects.toBe(thrown);
  });

  it("does not treat a string code \"-32601\" as method not found", async () => {
    const error = Object.assign(new Error("Method not found"), {
      code: "-32601",
    });

    await expect(
      safeRequest(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
});
