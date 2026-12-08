import { describe, expect, it } from "vitest";
import {
  companionDocument,
  normalizeCompanionEvent,
} from "./companion";

describe("companionDocument", () => {
  it("wraps an HTML fragment with the bridge", () => {
    const doc = companionDocument(
      '<button data-choice="a">方案 A</button>',
    );

    expect(doc).toContain("<!doctype html>");
    expect(doc).toContain('data-choice="a"');
    expect(doc).toContain('data-zoder-companion="1"');
  });

  it("injects the bridge into a full document", () => {
    const doc = companionDocument(
      "<html><body><p>hi</p></body></html>",
    );

    expect(doc).toContain("<p>hi</p>");
    expect(doc).toContain('data-zoder-companion="1"');
    expect(doc.indexOf("zoder-companion")).toBeLessThan(
      doc.indexOf("</body>"),
    );
  });
});

describe("normalizeCompanionEvent", () => {
  it("accepts a choice message", () => {
    expect(
      normalizeCompanionEvent({
        type: "zoder-companion",
        choice: "a",
        label: "方案 A",
      }),
    ).toMatchObject({ choice: "a", label: "方案 A" });
  });

  it("rejects missing or non-string choices", () => {
    expect(normalizeCompanionEvent({ type: "zoder-companion" })).toBeNull();
    expect(
      normalizeCompanionEvent({
        type: "zoder-companion",
        choice: 3,
      }),
    ).toBeNull();
    expect(normalizeCompanionEvent(null)).toBeNull();
  });

  it("truncates long labels and choices", () => {
    const event = normalizeCompanionEvent({
      type: "zoder-companion",
      choice: "x".repeat(600),
      label: "y".repeat(300),
    });

    expect(event?.choice).toHaveLength(500);
    expect(event?.label).toHaveLength(200);
  });
});
