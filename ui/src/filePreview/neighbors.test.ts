import { afterEach, describe, expect, it, vi } from "vitest";

const { readFileMetaMock, loadPreviewForMetaMock } = vi.hoisted(() => ({
  readFileMetaMock: vi.fn<(workspace: string, path: string) => Promise<unknown>>(),
  loadPreviewForMetaMock: vi.fn<(workspace: string, meta: unknown) => Promise<unknown>>(),
}));

vi.mock("./registry", () => ({
  readFileMeta: readFileMetaMock,
  loadPreviewForMeta: loadPreviewForMetaMock,
}));

import type { DirEntry, DirListing } from "../workspace";
import { neighborPaths, parentDirectory, preloadNeighborPreviews } from "./neighbors";

const entries: DirEntry[] = [
  { name: "a.txt", path: "a.txt", isDir: false },
  { name: "b.png", path: "b.png", isDir: false },
  { name: "folder", path: "folder", isDir: true },
  { name: "c.mp4", path: "c.mp4", isDir: false },
  { name: "d.pdf", path: "d.pdf", isDir: false },
  { name: "e.md", path: "e.md", isDir: false },
  { name: "f.jpg", path: "f.jpg", isDir: false },
];

function meta(kind: string, path: string, size = 1) {
  return { path, mime: "text/plain", kind, size, mtimeMs: 1 };
}

// `preloadNeighborPreviews` takes the tree's listing provider, which carries the
// backend's truncation flag alongside the entries. Local listings have no cap.
const listing = (entries: DirEntry[]): DirListing => ({ entries, truncated: false });

afterEach(() => {
  readFileMetaMock.mockReset();
  loadPreviewForMetaMock.mockReset();
});

describe("parentDirectory", () => {
  it("returns the parent of nested paths", () => {
    expect(parentDirectory("src/components/App.tsx")).toBe("src/components");
    expect(parentDirectory("src\\main.rs")).toBe("src");
    expect(parentDirectory("README.md")).toBe("");
  });
});

describe("neighborPaths", () => {
  it("skips directories and walks outward", () => {
    expect(neighborPaths(entries, "b.png", 1)).toEqual(["a.txt", "c.mp4"]);
    expect(neighborPaths(entries, "b.png", 2)).toEqual([
      "a.txt",
      "c.mp4",
      "d.pdf",
    ]);
  });

  it("returns nothing when the file is not listed", () => {
    expect(neighborPaths(entries, "missing.txt", 1)).toEqual([]);
  });
});

describe("preloadNeighborPreviews", () => {
  it("preloads only text, markdown and image neighbors", async () => {
    readFileMetaMock.mockImplementation(async (_workspace, path) => {
      if (path === "a.txt") return meta("text", path);
      if (path === "c.mp4") return meta("video", path);
      throw new Error(`unexpected path: ${path}`);
    });
    loadPreviewForMetaMock.mockResolvedValue({});

    const loaded = await preloadNeighborPreviews("G:/w", "b.png", async () => listing(entries));

    expect(loaded).toEqual(["a.txt"]);
    expect(loadPreviewForMetaMock).toHaveBeenCalledTimes(1);
  });

  it("skips images above the preload size limit", async () => {
    const single: DirEntry[] = [
      { name: "b.png", path: "b.png", isDir: false },
      { name: "g.jpg", path: "g.jpg", isDir: false },
    ];
    readFileMetaMock.mockImplementation(async (_workspace, path) =>
      meta("image", path, 9 * 1024 * 1024),
    );
    loadPreviewForMetaMock.mockResolvedValue({});

    const loaded = await preloadNeighborPreviews(
      "G:/w",
      "b.png",
      async () => listing(single),
    );

    expect(loaded).toEqual([]);
    expect(loadPreviewForMetaMock).not.toHaveBeenCalled();
  });

  it("stops before listing when already aborted", async () => {
    const listDir = vi.fn(async () => listing(entries));
    const controller = new AbortController();
    controller.abort();

    await expect(
      preloadNeighborPreviews("G:/w", "b.png", listDir, {
        signal: controller.signal,
      }),
    ).resolves.toEqual([]);
    expect(listDir).not.toHaveBeenCalled();
  });

  it("stops after the signal aborts mid-flight", async () => {
    const single: DirEntry[] = [
      { name: "a.txt", path: "a.txt", isDir: false },
      { name: "b.png", path: "b.png", isDir: false },
    ];
    let release: (value: unknown) => void = () => {};
    readFileMetaMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    loadPreviewForMetaMock.mockResolvedValue({});

    const controller = new AbortController();
    const run = preloadNeighborPreviews(
      "G:/w",
      "b.png",
      async () => listing(single),
      { signal: controller.signal },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    release(meta("text", "a.txt"));
    await run;

    expect(loadPreviewForMetaMock).not.toHaveBeenCalled();
  });

  it("ignores a failed directory listing", async () => {
    await expect(
      preloadNeighborPreviews("G:/w", "b.png", async () => {
        throw new Error("no dir");
      }),
    ).resolves.toEqual([]);
  });

  it("keeps preloading when one neighbor fails", async () => {
    readFileMetaMock.mockImplementation(async (_workspace, path) => {
      if (path === "a.txt") return meta("text", path);
      if (path === "b.png") return meta("image", path);
      if (path === "d.pdf") return meta("pdf", path);
      if (path === "e.md") return meta("markdown", path);
      throw new Error(`unexpected path: ${path}`);
    });
    loadPreviewForMetaMock.mockImplementation(async (_workspace, value) => {
      if ((value as { path: string }).path === "a.txt") {
        throw new Error("read failed");
      }
      return {};
    });

    const loaded = await preloadNeighborPreviews(
      "G:/w",
      "c.mp4",
      async () => listing(entries),
      { radius: 2 },
    );

    expect(loaded.sort()).toEqual(["b.png", "e.md"]);
  });
});
