import { describe, expect, it } from "vitest";
import { visibleTranscript } from "./transcriptView";

describe("visibleTranscript", () => {
  it("uses the deferred items while the session still matches", () => {
    const deferred = { currentId: "a", items: ["old"] };
    expect(visibleTranscript(deferred, "a", ["live"])).toEqual(["old"]);
  });

  it("falls back to live items after a session switch", () => {
    const deferred = { currentId: "a", items: ["old"] };
    expect(visibleTranscript(deferred, "b", ["next"])).toEqual(["next"]);
  });
});
