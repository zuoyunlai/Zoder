import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const isTauri = vi.fn(() => true);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => isTauri(),
}));

import {
  flushRemoteDrafts,
  hydrateDrafts,
  loadDrafts,
  saveDrafts,
} from "./drafts";

describe("drafts", () => {
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    isTauri.mockReturnValue(true);
    invoke.mockResolvedValue([]);
  });

  it("round-trips non-empty drafts", () => {
    saveDrafts({ a: "hello", b: "  " });

    expect(loadDrafts()).toEqual({ a: "hello" });
  });

  it("ignores invalid stored data", () => {
    localStorage.setItem("zoder.drafts", "not json");
    expect(loadDrafts()).toEqual({});

    localStorage.setItem("zoder.drafts", "[1,2]");
    expect(loadDrafts()).toEqual({});

    localStorage.setItem("zoder.drafts", JSON.stringify({ a: 1, b: "ok" }));
    expect(loadDrafts()).toEqual({ b: "ok" });
  });

  it("caps the stored draft count and total size", () => {
    const many = Object.fromEntries(
      Array.from({ length: 210 }, (_, index) => [`s${index}`, `draft ${index}`]),
    );
    const manyResult = saveDrafts(many);
    expect(Object.keys(loadDrafts())).toHaveLength(200);
    expect(manyResult.dropped).toBe(10);

    const sizeResult = saveDrafts({
      big: "x".repeat(150_000),
      tooBig: "y".repeat(150_000),
    });
    expect(Object.keys(loadDrafts())).toEqual(["big"]);
    expect(sizeResult.dropped).toBe(1);
  });

  it("reports remote save failures", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockRejectedValue(new Error("磁盘已满"));
    const onError = vi.fn();

    await flushRemoteDrafts({ "error-1": "text" }, onError);

    expect(onError).toHaveBeenCalledWith("磁盘已满");
  });

  it("merges remote drafts over local and pushes local-only ones", async () => {
    invoke.mockImplementation(
      (command: string, args?: Record<string, unknown>) => {
        if (command === "draft_list") {
          return Promise.resolve([
            { sessionId: "remote-1", text: "remote", seq: 5, updatedAt: 1 },
          ]);
        }
        if (command === "draft_set") {
          return Promise.resolve({
            accepted: true,
            entry: {
              sessionId: args?.sessionId,
              text: args?.text,
              seq: args?.seq,
              updatedAt: 1,
            },
          });
        }
        return Promise.resolve(undefined);
      },
    );
    saveDrafts({ "remote-1": "local", "local-only-1": "keep me" });

    const merged = await hydrateDrafts();

    expect(merged).toEqual({ "remote-1": "remote", "local-only-1": "keep me" });
    expect(invoke).toHaveBeenCalledWith(
      "draft_set",
      expect.objectContaining({
        sessionId: "local-only-1",
        text: "keep me",
      }),
    );
  });

  it("flushes only changed drafts", async () => {
    invoke.mockImplementation(
      (command: string, args?: Record<string, unknown>) =>
        command === "draft_set"
          ? Promise.resolve({
              accepted: true,
              entry: {
                sessionId: args?.sessionId,
                text: args?.text,
                seq: args?.seq,
                updatedAt: 1,
              },
            })
          : Promise.resolve([]),
    );

    await flushRemoteDrafts({ "flush-1": "hello" });
    expect(
      invoke.mock.calls.filter(([command]) => command === "draft_set"),
    ).toHaveLength(1);

    await flushRemoteDrafts({ "flush-1": "hello" });
    expect(
      invoke.mock.calls.filter(([command]) => command === "draft_set"),
    ).toHaveLength(1);
  });

  it("adopts the stored draft when a save is stale", async () => {
    invoke.mockImplementation((command: string) =>
      command === "draft_set"
        ? Promise.resolve({
            accepted: false,
            entry: {
              sessionId: "stale-1",
              text: "newer",
              seq: 99,
              updatedAt: 1,
            },
          })
        : Promise.resolve([]),
    );

    const adopted = await flushRemoteDrafts({ "stale-1": "older" });

    expect(adopted).toEqual({ "stale-1": "newer" });
  });

  it("does nothing outside the desktop app", async () => {
    isTauri.mockReturnValue(false);

    expect(await hydrateDrafts()).toEqual({});
    expect(await flushRemoteDrafts({ "web-1": "draft" })).toEqual({});
    expect(invoke).not.toHaveBeenCalled();
  });
});
