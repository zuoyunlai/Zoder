import { describe, expect, it, vi } from "vitest";
import {
  addAttentionItem,
  attentionKindsBySession,
  attentionTitleKey,
  loadAttentionItems,
  markAllAttentionRead,
  markAttentionRead,
  permissionAttentionForSession,
  pruneAttentionItems,
  removeAttentionForSession,
  removeAttentionItem,
  removeReadAttentionItems,
  saveAttentionItems,
  subagentAttentionItem,
  unreadAttentionCount,
  type AttentionItem,
} from "./attention";

function item(overrides: Partial<AttentionItem> = {}): AttentionItem {
  return {
    id: "a1",
    sessionId: "s1",
    kind: "done",
    title: "会话一",
    summary: "",
    createdAt: 1,
    read: false,
    ...overrides,
  };
}

describe("attention items", () => {
  const completion = {
    state: "complete" as const,
    total: 2,
    completed: 2,
    failed: 0,
    tasks: [],
  };

  it("turns subagent completion into a done or error item", () => {
    expect(
      subagentAttentionItem("s1", "t1", completion, "Session", 5),
    ).toMatchObject({
      id: "subagent-s1-t1-done",
      sessionId: "s1",
      kind: "done",
      summary: "Session",
      createdAt: 5,
    });

    const failed = subagentAttentionItem(
      "s1",
      "t1",
      { ...completion, completed: 1, failed: 1 },
      "Session",
      6,
    );
    expect(failed).toMatchObject({
      id: "subagent-s1-t1-failed",
      kind: "error",
    });
    expect(failed?.title).toContain("1");
  });

  it("ignores running or empty subagent progress", () => {
    expect(
      subagentAttentionItem(
        "s1",
        "t1",
        { ...completion, state: "running" },
        "Session",
        1,
      ),
    ).toBeNull();
    expect(
      subagentAttentionItem(
        "s1",
        "t1",
        { ...completion, total: 0, completed: 0 },
        "Session",
        1,
      ),
    ).toBeNull();
  });

  it("adds a new item at the front", () => {
    const first = item({ id: "a1" });
    const second = item({ id: "a2", sessionId: "s2" });

    expect(addAttentionItem([first], second)).toEqual([second, first]);
  });

  it("replaces an existing unread completion for the same session and kind", () => {
    const previous = item({ id: "old", sessionId: "s1", kind: "done" });
    const next = item({ id: "new", sessionId: "s1", kind: "done" });

    expect(addAttentionItem([previous], next)).toEqual([next]);
  });

  it("keeps colliding session completions from different backends", () => {
    const alpha = item({
      id: "a1",
      sessionId: "shared",
      kind: "done",
      backendId: "alpha",
    });
    const beta = item({
      id: "b1",
      sessionId: "shared",
      kind: "done",
      backendId: "beta",
    });
    expect(addAttentionItem([alpha], beta)).toEqual([beta, alpha]);
    expect(addAttentionItem([alpha], { ...alpha, id: "a2" })).toEqual([
      { ...alpha, id: "a2" },
    ]);
  });

  it("keeps completed items from different sessions", () => {
    const one = item({ id: "a1", sessionId: "s1" });
    const two = item({ id: "a2", sessionId: "s2" });

    expect(addAttentionItem([one], two)).toEqual([two, one]);
  });

  it("keeps multiple permission items for the same session", () => {
    const first = item({ id: "p1", sessionId: "s1", kind: "permission" });
    const second = item({ id: "p2", sessionId: "s1", kind: "permission" });

    expect(addAttentionItem([first], second)).toEqual([second, first]);
  });

  it("does not replace a read completion", () => {
    const read = item({ id: "old", sessionId: "s1", read: true });
    const next = item({ id: "new", sessionId: "s1" });

    expect(addAttentionItem([read], next)).toEqual([next, read]);
  });

  it("marks only the requested item as read", () => {
    const one = item({ id: "a1" });
    const two = item({ id: "a2", sessionId: "s2" });

    expect(markAttentionRead([one, two], "a1")).toEqual([
      { ...one, read: true },
      two,
    ]);
  });

  it("marks all items as read", () => {
    const one = item({ id: "a1" });
    const two = item({ id: "a2", sessionId: "s2", read: true });

    expect(markAllAttentionRead([one, two])).toEqual([
      { ...one, read: true },
      two,
    ]);
  });

  it("does not mark pending permissions read when marking all", () => {
    const permission = item({ id: "p1", kind: "permission" });
    const done = item({ id: "d1" });

    expect(markAllAttentionRead([permission, done])).toEqual([
      permission,
      { ...done, read: true },
    ]);
  });

  it("provides a localized title key for each kind", () => {
    expect(attentionTitleKey("permission")).toBe("工具调用");
    expect(attentionTitleKey("done")).toBe("会话已完成");
    expect(attentionTitleKey("error")).toBe("会话出错");
  });

  it("removes one item by id", () => {
    const one = item({ id: "a1" });
    const two = item({ id: "a2", sessionId: "s2" });

    expect(removeAttentionItem([one, two], "a1")).toEqual([two]);
  });

  it("removes read items and keeps unread permissions", () => {
    const read = item({ id: "r1", read: true });
    const unread = item({ id: "u1" });
    const permission = item({ id: "p1", kind: "permission" });

    expect(removeReadAttentionItems([read, unread, permission])).toEqual([
      unread,
      permission,
    ]);
  });

  it("removes only the requested kind for a session", () => {
    const permission = item({ id: "p1", sessionId: "s1", kind: "permission" });
    const done = item({ id: "d1", sessionId: "s1", kind: "done" });
    const other = item({ id: "d2", sessionId: "s2", kind: "done" });

    expect(
      removeAttentionForSession([permission, done, other], "s1", "permission"),
    ).toEqual([done, other]);
  });

  it("removes every kind for a session when no kind is given", () => {
    const permission = item({ id: "p1", sessionId: "s1", kind: "permission" });
    const done = item({ id: "d1", sessionId: "s1", kind: "done" });
    const other = item({ id: "d2", sessionId: "s2", kind: "done" });

    expect(removeAttentionForSession([permission, done, other], "s1")).toEqual([
      other,
    ]);
  });

  it("finds the pending permission for a session", () => {
    const done = item({ id: "d1", kind: "done" });
    const permission = item({ id: "p1", kind: "permission" });

    expect(
      permissionAttentionForSession([done, permission], "s1"),
    ).toEqual(permission);
    expect(permissionAttentionForSession([done], "s1")).toBeUndefined();
  });

  it("counts unread items", () => {
    expect(
      unreadAttentionCount([
        item({ id: "a1" }),
        item({ id: "a2", read: true }),
        item({ id: "a3" }),
      ]),
    ).toBe(2);
  });

  it("groups unread kinds by session without duplicates", () => {
    const items = [
      item({ id: "p1", sessionId: "s1", kind: "permission" }),
      item({ id: "p2", sessionId: "s1", kind: "permission" }),
      item({ id: "d1", sessionId: "s1", kind: "done" }),
      item({ id: "e1", sessionId: "s2", kind: "error" }),
      item({ id: "d2", sessionId: "s2", kind: "done", read: true }),
    ];

    expect(attentionKindsBySession(items)).toEqual({
      s1: ["permission", "done"],
      s2: ["error"],
    });
  });

  it("filters attention badges and removals by owning backend", () => {
    const items = [
      item({ id: "a1", sessionId: "s1", kind: "permission", backendId: "alpha" }),
      item({ id: "b1", sessionId: "s1", kind: "error", backendId: "beta" }),
    ];
    expect(attentionKindsBySession(items, "alpha")).toEqual({
      s1: ["permission"],
    });
    expect(attentionKindsBySession(items, "beta")).toEqual({
      s1: ["error"],
    });
    expect(
      removeAttentionForSession(items, "s1", "permission", "alpha"),
    ).toEqual([items[1]]);
  });
});

describe("attention persistence", () => {
  it("prunes read items beyond the cap while keeping unread", () => {
    const items: AttentionItem[] = [];
    for (let index = 0; index < 105; index += 1) {
      items.push(item({ id: `r${index}`, createdAt: index, read: true }));
    }
    items.push(item({ id: "u1", createdAt: 200, read: false }));
    items.push(item({ id: "u2", createdAt: 201, read: false }));

    const pruned = pruneAttentionItems(items);

    expect(
      pruned.filter((entry) => entry.kind !== "permission"),
    ).toHaveLength(100);
    expect(pruned.some((entry) => entry.id === "u1")).toBe(true);
    expect(pruned.some((entry) => entry.id === "u2")).toBe(true);
    expect(pruned.some((entry) => entry.id === "r104")).toBe(true);
    expect(pruned.some((entry) => entry.id === "r0")).toBe(false);
  });

  it("keeps every permission item when pruning", () => {
    const items: AttentionItem[] = [];
    for (let index = 0; index < 101; index += 1) {
      items.push(
        item({ id: `p${index}`, kind: "permission", createdAt: index }),
      );
    }
    for (let index = 0; index < 105; index += 1) {
      items.push(item({ id: `d${index}`, createdAt: index, read: true }));
    }

    const pruned = pruneAttentionItems(items);

    expect(
      pruned.filter((entry) => entry.kind === "permission"),
    ).toHaveLength(101);
    expect(
      pruned.filter((entry) => entry.kind !== "permission"),
    ).toHaveLength(100);
  });

  it("keeps elicitation items transient and out of persistence", () => {
    const items: AttentionItem[] = [
      item({ id: "e1", kind: "elicitation", createdAt: 500 }),
      ...Array.from({ length: 105 }, (_, index) =>
        item({ id: `r${index}`, createdAt: index, read: true }),
      ),
    ];

    const pruned = pruneAttentionItems(items);
    expect(pruned.some((entry) => entry.id === "e1")).toBe(true);
    expect(
      pruned.filter((entry) => entry.kind !== "elicitation"),
    ).toHaveLength(100);

    let saved = "";
    saveAttentionItems(items, {
      setItem: (_key: string, value: string) => {
        saved = value;
      },
    });
    expect(JSON.parse(saved).value).toHaveLength(100);
    expect(
      JSON.parse(saved).value.some(
        (entry: AttentionItem) => entry.kind === "elicitation",
      ),
    ).toBe(false);
  });

  it("does not mark elicitation items read", () => {
    expect(
      markAllAttentionRead([item({ id: "e1", kind: "elicitation" })]),
    ).toEqual([item({ id: "e1", kind: "elicitation" })]);
  });

  it("caps persisted non-permission items", () => {
    let saved = "";
    const items = Array.from({ length: 105 }, (_, index) =>
      item({ id: `r${index}`, createdAt: index, read: true }),
    );

    saveAttentionItems(items, {
      setItem: (_key: string, value: string) => {
        saved = value;
      },
    });

    expect(JSON.parse(saved).value).toHaveLength(100);
  });

  it("loads only valid non-permission items", () => {
    const storage = {
      getItem: vi.fn(() =>
        JSON.stringify([
          item({ id: "done", kind: "done" }),
          item({ id: "permission", kind: "permission" }),
          item({ id: "bad-kind", kind: "other" as never }),
          { id: "missing-session" },
          "not-an-object",
        ]),
      ),
    };

    expect(loadAttentionItems(storage)).toEqual([
      item({ id: "done", kind: "done" }),
    ]);
  });

  it("drops permission items when saving", () => {
    let saved = "";
    const storage = {
      setItem: vi.fn((_key: string, value: string) => {
        saved = value;
      }),
    };

    saveAttentionItems(
      [
        item({ id: "permission", kind: "permission" }),
        item({ id: "done", kind: "done" }),
      ],
      storage,
    );

    expect(JSON.parse(saved).value).toEqual([item({ id: "done", kind: "done" })]);
  });

  it("tolerates invalid JSON and unavailable storage", () => {
    expect(
      loadAttentionItems({ getItem: () => "not json" }),
    ).toEqual([]);
    expect(
      loadAttentionItems({
        getItem: () => {
          throw new Error("unavailable");
        },
      }),
    ).toEqual([]);
    expect(() =>
      saveAttentionItems([item()], {
        setItem: () => {
          throw new Error("unavailable");
        },
      }),
    ).not.toThrow();
  });
});
