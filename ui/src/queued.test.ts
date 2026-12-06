import { beforeEach, describe, expect, it } from "vitest";
import { loadQueued, saveQueued, type QueuedMessage } from "./queued";

describe("queued messages", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("round-trips text and attachments", () => {
    const message: QueuedMessage = {
      text: "next",
      attachments: [
        {
          id: "a1",
          name: "notes.txt",
          kind: "text",
          mimeType: "text/plain",
          size: 5,
          text: "hello",
        },
      ],
    };
    saveQueued(new Map([["s1", [message]]]));

    expect(loadQueued().get("s1")).toEqual([message]);
  });

  it("ignores empty and malformed entries", () => {
    localStorage.setItem(
      "zoder.queued",
      JSON.stringify({
        s1: [
          { text: "  ", attachments: [] },
          { attachments: [] },
          { text: "ok", attachments: [{ id: 1 }] },
        ],
        s2: "nope",
      }),
    );

    expect(loadQueued()).toEqual(new Map([["s1", [{ text: "ok", attachments: [] }]]]));
  });

  it("caps persisted size and handles invalid storage", () => {
    saveQueued(
      new Map([
        [
          "s1",
          [
            { text: "x".repeat(700_000), attachments: [] },
            { text: "y".repeat(700_000), attachments: [] },
          ],
        ],
      ]),
    );
    expect(loadQueued().get("s1")).toHaveLength(1);

    localStorage.setItem("zoder.queued", "not json");
    expect(loadQueued()).toEqual(new Map());
  });
});
