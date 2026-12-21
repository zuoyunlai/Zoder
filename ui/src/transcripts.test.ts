import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  isTauriMock: vi.fn<() => boolean>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import type { TranscriptItem } from "./acp/transcript";
import {
  listTranscriptArchives,
  readTranscriptArchive,
  transcriptArchiveContent,
  writeTranscriptArchive,
} from "./transcripts";

function userItem(text: string): TranscriptItem {
  return { kind: "user", id: "item-1", text } as TranscriptItem;
}

describe("transcripts", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(true);
  });

  it("serializes items with archive metadata", () => {
    const content = transcriptArchiveContent(
      "session-1",
      [userItem("hello"), userItem("world")],
      1234,
    );
    const parsed = JSON.parse(content);

    expect(parsed).toMatchObject({
      version: 1,
      sessionId: "session-1",
      archivedAt: 1234,
      itemCount: 2,
      truncated: false,
    });
    expect(parsed.items[0].text).toBe("hello");
  });

  it("truncates long strings and omits attachment data URLs", () => {
    const item = {
      kind: "user",
      id: "item-2",
      text: "x".repeat(20_000),
      attachments: [
        {
          name: "image.png",
          kind: "image",
          mimeType: "image/png",
          dataUrl: `data:image/png;base64,${"A".repeat(5_000)}`,
        },
      ],
    } as TranscriptItem;

    const parsed = JSON.parse(
      transcriptArchiveContent("session-1", [item]),
    );

    expect(parsed.truncated).toBe(true);
    expect(parsed.items[0].text.length).toBeLessThanOrEqual(16_001);
    expect(parsed.items[0].text.endsWith("…")).toBe(true);
    expect(parsed.items[0].attachments[0].dataUrl).toBeNull();
  });

  it("redacts secrets before the archive is written", () => {
    const item = {
      kind: "tool",
      id: "item-3",
      title: "run",
      detail: { output: "export KEY=sk-abcdefghijklmnopqrstuvwxyz012345" },
    } as unknown as TranscriptItem;

    const parsed = JSON.parse(
      transcriptArchiveContent("session-1", [userItem("hello"), item]),
    );

    expect(parsed.items[0].text).toBe("hello");
    expect(parsed.items[1].detail.output).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(parsed.items[1].detail.output).toContain("*".repeat(20));
  });

  it("keeps the archive under the size budget", () => {
    const items = Array.from({ length: 1_000 }, (_, index) =>
      userItem(`${index}:${"y".repeat(5_000)}`),
    );

    const content = transcriptArchiveContent("session-1", items);
    const parsed = JSON.parse(content);

    expect(content.length).toBeLessThanOrEqual(4_000_000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.retainedItems).toBeLessThan(1_000);
  });

  it("writes, lists and reads through the desktop commands", async () => {
    const meta = { id: "1-abc", createdAt: 1, bytes: 2 };
    invokeMock.mockResolvedValueOnce(meta);
    expect(await writeTranscriptArchive("session-1", "{}")).toEqual(meta);
    expect(invokeMock).toHaveBeenCalledWith("archive_transcript_write", {
      sessionId: "session-1",
      content: "{}",
      backendId: null,
    });

    invokeMock.mockResolvedValueOnce([meta]);
    expect(await listTranscriptArchives("session-1")).toEqual([meta]);
    expect(invokeMock).toHaveBeenCalledWith("archive_transcript_list", {
      sessionId: "session-1",
      backendId: null,
    });

    invokeMock.mockResolvedValueOnce("archived");
    expect(await readTranscriptArchive("session-1", "1-abc")).toBe("archived");
    expect(invokeMock).toHaveBeenCalledWith("archive_transcript_read", {
      sessionId: "session-1",
      id: "1-abc",
      backendId: null,
    });
  });

  it("passes the owning backend when archiving colliding session ids", async () => {
    const meta = { id: "2-def", createdAt: 2, bytes: 3 };
    invokeMock.mockResolvedValueOnce(meta);
    expect(
      await writeTranscriptArchive("session-1", "{}", "alpha"),
    ).toEqual(meta);
    expect(invokeMock).toHaveBeenCalledWith("archive_transcript_write", {
      sessionId: "session-1",
      content: "{}",
      backendId: "alpha",
    });

    invokeMock.mockResolvedValueOnce([meta]);
    await listTranscriptArchives("session-1", "alpha");
    expect(invokeMock).toHaveBeenCalledWith("archive_transcript_list", {
      sessionId: "session-1",
      backendId: "alpha",
    });

    invokeMock.mockResolvedValueOnce("archived");
    await readTranscriptArchive("session-1", "2-def", "alpha");
    expect(invokeMock).toHaveBeenCalledWith("archive_transcript_read", {
      sessionId: "session-1",
      id: "2-def",
      backendId: "alpha",
    });
  });

  it("degrades quietly outside the desktop app and on failures", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    isTauriMock.mockReturnValue(false);
    expect(await writeTranscriptArchive("s", "{}")).toBeNull();
    expect(await listTranscriptArchives("s")).toEqual([]);
    expect(await readTranscriptArchive("s", "1")).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();

    isTauriMock.mockReturnValue(true);
    invokeMock.mockRejectedValueOnce(new Error("disk full"));
    expect(await writeTranscriptArchive("s", "{}")).toBeNull();
    invokeMock.mockRejectedValueOnce(new Error("disk full"));
    expect(await listTranscriptArchives("s")).toEqual([]);
    invokeMock.mockRejectedValueOnce(new Error("disk full"));
    expect(await readTranscriptArchive("s", "1")).toBeNull();
  });
});
