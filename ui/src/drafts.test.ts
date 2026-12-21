import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const isTauri = vi.fn(() => true);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => isTauri(),
}));

import { textAttachment } from "./attachments";
import {
  flushRemoteDrafts,
  hydrateDrafts,
  loadDrafts,
  saveDrafts,
} from "./drafts";

describe("drafts", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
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

    await flushRemoteDrafts(
      { drafts: { "error-1": "text" }, attachments: {} },
      onError,
    );

    expect(onError).toHaveBeenCalledWith("磁盘已满");
  });

  it("merges remote drafts and attachments over local ones", async () => {
    const attachment = textAttachment({
      name: "note.txt",
      text: "remote note",
    });
    invoke.mockImplementation(
      (command: string, args?: Record<string, unknown>) => {
        if (command === "draft_list") {
          return Promise.resolve([
            {
              sessionId: "remote-1",
              text: "remote",
              seq: 5,
              updatedAt: 1,
              attachments: [attachment],
            },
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
              attachments: args?.attachments,
            },
          });
        }
        return Promise.resolve(undefined);
      },
    );
    saveDrafts({ "remote-1": "local", "local-only-1": "keep me" });

    const merged = await hydrateDrafts();

    expect(merged.drafts).toEqual({
      "remote-1": "remote",
      "local-only-1": "keep me",
    });
    expect(merged.attachments["remote-1"]).toEqual([attachment]);
    expect(invoke).toHaveBeenCalledWith(
      "draft_set",
      expect.objectContaining({
        sessionId: "local-only-1",
        text: "keep me",
        attachments: [],
      }),
    );
  });

  it("keeps colliding session drafts separate across backends", async () => {
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) => {
      if (command === "draft_list") {
        return Promise.resolve([
          {
            sessionId: "shared",
            backendId: "alpha",
            text: "alpha remote",
            seq: 1,
            updatedAt: 1,
          },
          {
            sessionId: "shared",
            backendId: "beta",
            text: "beta remote",
            seq: 1,
            updatedAt: 1,
          },
          {
            sessionId: "shared",
            text: "legacy remote",
            seq: 1,
            updatedAt: 1,
          },
        ]);
      }
      if (command === "draft_set") {
        return Promise.resolve({
          accepted: true,
          entry: {
            sessionId: args?.sessionId,
            backendId: args?.backendId ?? undefined,
            text: args?.text,
            seq: args?.seq,
            updatedAt: 1,
          },
        });
      }
      return Promise.resolve(undefined);
    });
    saveDrafts({ "alpha:shared": "local alpha", "local-only": "keep" });

    const merged = await hydrateDrafts();

    expect(merged.drafts).toEqual({
      "alpha:shared": "alpha remote",
      "beta:shared": "beta remote",
      shared: "legacy remote",
      "local-only": "keep",
    });
    expect(invoke).toHaveBeenCalledWith(
      "draft_set",
      expect.objectContaining({ sessionId: "local-only" }),
    );
  });

  it("flushes and deletes scoped drafts with their owning backend", async () => {
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) =>
      command === "draft_set"
        ? Promise.resolve({
            accepted: true,
            entry: {
              sessionId: args?.sessionId,
              backendId: args?.backendId ?? undefined,
              text: args?.text,
              seq: args?.seq,
              updatedAt: 1,
            },
          })
        : Promise.resolve(undefined),
    );

    await flushRemoteDrafts({
      drafts: { "alpha:shared": "alpha", "beta:shared": "beta" },
      attachments: {},
    });
    expect(invoke).toHaveBeenCalledWith(
      "draft_set",
      expect.objectContaining({
        sessionId: "shared",
        backendId: "alpha",
        text: "alpha",
      }),
    );
    expect(invoke).toHaveBeenCalledWith(
      "draft_set",
      expect.objectContaining({
        sessionId: "shared",
        backendId: "beta",
        text: "beta",
      }),
    );

    await flushRemoteDrafts({
      drafts: { "alpha:shared": "", "beta:shared": "beta" },
      attachments: {},
    });
    expect(invoke).toHaveBeenCalledWith("draft_delete", {
      sessionId: "shared",
      backendId: "alpha",
    });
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

    await flushRemoteDrafts({
      drafts: { "flush-1": "hello" },
      attachments: {},
    });
    expect(
      invoke.mock.calls.filter(([command]) => command === "draft_set"),
    ).toHaveLength(1);

    await flushRemoteDrafts({
      drafts: { "flush-1": "hello" },
      attachments: {},
    });
    expect(
      invoke.mock.calls.filter(([command]) => command === "draft_set"),
    ).toHaveLength(1);
  });

  it("syncs attachments alongside drafts", async () => {
    const attachment = textAttachment({ name: "note.txt", text: "note" });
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
                attachments: args?.attachments,
              },
            })
          : Promise.resolve([]),
    );

    await flushRemoteDrafts({
      drafts: {},
      attachments: { "attach-1": [attachment] },
    });

    expect(invoke).toHaveBeenCalledWith(
      "draft_set",
      expect.objectContaining({
        sessionId: "attach-1",
        attachments: [attachment],
      }),
    );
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

    const adopted = await flushRemoteDrafts({
      drafts: { "stale-1": "older" },
      attachments: {},
    });

    expect(adopted).toEqual({
      "stale-1": { text: "newer", attachments: [] },
    });
  });

  it("keeps newly added attachments when a save is stale", async () => {
    const remoteAttachment = textAttachment({
      name: "remote.txt",
      text: "remote",
    });
    const localAttachment = textAttachment({
      name: "local.txt",
      text: "local",
    });
    const calls: Array<Record<string, unknown>> = [];
    invoke.mockImplementation(
      (command: string, args?: Record<string, unknown>) => {
        if (command !== "draft_set") return Promise.resolve([]);
        calls.push(args ?? {});
        if (calls.length === 1) {
          return Promise.resolve({
            accepted: false,
            entry: {
              sessionId: "stale-2",
              text: "newer text",
              seq: 99,
              updatedAt: 1,
              attachments: [remoteAttachment],
            },
          });
        }
        return Promise.resolve({
          accepted: true,
          entry: {
            sessionId: args?.sessionId,
            text: args?.text,
            seq: args?.seq,
            updatedAt: 1,
            attachments: args?.attachments,
          },
        });
      },
    );

    const adopted = await flushRemoteDrafts({
      drafts: { "stale-2": "older text" },
      attachments: { "stale-2": [remoteAttachment, localAttachment] },
    });

    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      text: "newer text",
      attachments: [remoteAttachment, localAttachment],
    });
    expect(adopted["stale-2"]).toEqual({
      text: "newer text",
      attachments: [remoteAttachment, localAttachment],
    });
  });

  it("does nothing outside the desktop app", async () => {
    isTauri.mockReturnValue(false);

    expect(await hydrateDrafts()).toEqual({ drafts: {}, attachments: {} });
    expect(
      await flushRemoteDrafts({
        drafts: { "web-1": "draft" },
        attachments: {},
      }),
    ).toEqual({});
    expect(invoke).not.toHaveBeenCalled();
  });

  function pairBrowser(readOnly = false) {
    sessionStorage.setItem(
      "zoder.bootstrap",
      JSON.stringify({
        acpUrl: "ws://127.0.0.1:51789/acp",
        token: "client-token",
        cwd: "G:\\work",
        ...(readOnly ? { readOnly: true } : {}),
      }),
    );
  }

  it("syncs drafts through the pairing gateway in browser mode", async () => {
    isTauri.mockReturnValue(false);
    pairBrowser();
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, init });
        if (url.endsWith("/draft/list")) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              {
                sessionId: "remote-1",
                text: "remote",
                seq: 5,
                updatedAt: 1,
                attachments: [],
              },
            ],
          } as Response;
        }
        const body = JSON.parse(String(init?.body ?? "{}"));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            accepted: true,
            entry: { ...body, updatedAt: 1 },
          }),
        } as Response;
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const merged = await hydrateDrafts();

    expect(merged.drafts["remote-1"]).toBe("remote");
    expect(requests[0].url).toBe("http://127.0.0.1:51789/draft/list");
    expect(
      (requests[0].init?.headers as Record<string, string>).Authorization,
    ).toBe("Bearer client-token");

    await flushRemoteDrafts({
      drafts: { "web-1": "hello" },
      attachments: {},
    });
    const set = requests.find((request) => request.url.endsWith("/draft/set"));
    expect(set).toBeDefined();
    expect(JSON.parse(String(set?.init?.body))).toMatchObject({
      sessionId: "web-1",
      text: "hello",
    });
  });

  it("keeps browser drafts local for read-only pairing links", async () => {
    isTauri.mockReturnValue(false);
    pairBrowser(true);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(await hydrateDrafts()).toEqual({ drafts: {}, attachments: {} });
    expect(
      await flushRemoteDrafts({
        drafts: { "web-1": "draft" },
        attachments: {},
      }),
    ).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces gateway draft errors in browser mode", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    isTauri.mockReturnValue(false);
    pairBrowser();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: "单条草稿超过 200000 字符上限" }),
      })),
    );
    const onError = vi.fn();

    await flushRemoteDrafts(
      { drafts: { "web-1": "too big" }, attachments: {} },
      onError,
    );

    expect(onError).toHaveBeenCalledWith("单条草稿超过 200000 字符上限");
  });
});
