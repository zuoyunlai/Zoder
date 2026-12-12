import { afterEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

import {
  clearPreviewCache,
  createPreviewRegistry,
  DEFAULT_PREVIEW_PROVIDERS,
  IMAGE_PREVIEW_MAX_DIMENSION,
  loadPreviewForFile,
  loadPreviewForMeta,
  readFileMeta,
  releaseWorkspaceHtml,
  releaseWorkspaceMedia,
  remoteFileMeta,
  resolvePreviewProvider,
  type FileMeta,
} from "./registry";

function meta(
  kind: FileMeta["kind"],
  mime: string,
  path = "file.txt",
): FileMeta {
  return {
    path,
    mime,
    kind,
    size: 12,
    mtimeMs: 1_700_000_000_000,
  };
}

afterEach(() => {
  invokeMock.mockReset();
  clearPreviewCache();
});

describe("preview provider registry", () => {
  it("resolves the built-in provider for each file kind", () => {
    expect(
      resolvePreviewProvider(meta("markdown", "text/markdown", "a.md")).id,
    ).toBe("markdown");
    expect(resolvePreviewProvider(meta("text", "text/plain", "a.txt")).id).toBe(
      "text",
    );
    expect(resolvePreviewProvider(meta("image", "image/png", "a.png")).id).toBe(
      "image",
    );
    expect(
      resolvePreviewProvider(meta("binary", "application/pdf", "a.pdf")).id,
    ).toBe("binary");
  });

  it("falls back to the binary provider when a provider is disabled", () => {
    const provider = resolvePreviewProvider(
      meta("image", "image/png", "a.png"),
      { disabled: ["image"] },
    );

    expect(provider.id).toBe("binary");
  });

  it("prefers a higher-priority custom provider", () => {
    const pdf = {
      id: "pdf",
      kind: "binary" as const,
      priority: 90,
      canOpen: (candidate: FileMeta) => candidate.mime === "application/pdf",
      load: async () => ({ content: "pdf" }),
    };
    const registry = createPreviewRegistry([...DEFAULT_PREVIEW_PROVIDERS, pdf]);

    expect(
      registry.resolve(meta("binary", "application/pdf", "a.pdf")).id,
    ).toBe("pdf");
    expect(registry.resolve(meta("binary", "application/zip", "a.zip")).id).toBe(
      "binary",
    );
  });

  it("loads text through read_workspace_file", async () => {
    invokeMock.mockResolvedValue("hello");
    const provider = resolvePreviewProvider(meta("text", "text/plain", "a.txt"));

    await expect(
      provider.load({
        meta: meta("text", "text/plain", "a.txt"),
        workspace: "G:/w",
      }),
    ).resolves.toEqual({ content: "hello" });
    expect(invokeMock).toHaveBeenCalledWith("read_workspace_file", {
      workspace: "G:/w",
      relative: "a.txt",
    });
  });

  it("loads images through read_workspace_image", async () => {
    invokeMock.mockResolvedValue("data:image/png;base64,AAAA");
    const provider = resolvePreviewProvider(meta("image", "image/png", "a.png"));

    await expect(
      provider.load({
        meta: meta("image", "image/png", "a.png"),
        workspace: "G:/w",
      }),
    ).resolves.toEqual({ image: "data:image/png;base64,AAAA" });
    expect(invokeMock).toHaveBeenCalledWith("read_workspace_image", {
      workspace: "G:/w",
      relative: "a.png",
      maxDimension: IMAGE_PREVIEW_MAX_DIMENSION,
    });
  });

  it("resolves the pdf and media providers", () => {
    expect(
      resolvePreviewProvider(meta("pdf", "application/pdf", "a.pdf")).id,
    ).toBe("pdf");
    expect(
      resolvePreviewProvider(meta("audio", "audio/mpeg", "a.mp3")).id,
    ).toBe("audio");
    expect(
      resolvePreviewProvider(meta("video", "video/mp4", "a.mp4")).id,
    ).toBe("video");
  });

  it("loads media through prepare_workspace_media", async () => {
    invokeMock.mockResolvedValue("http://127.0.0.1:9999/ticket");
    const provider = resolvePreviewProvider(meta("video", "video/mp4", "clip.mp4"));

    await expect(
      provider.load({
        meta: meta("video", "video/mp4", "clip.mp4"),
        workspace: "C:\\work",
      }),
    ).resolves.toEqual({ url: "http://127.0.0.1:9999/ticket" });
    expect(invokeMock).toHaveBeenCalledWith("prepare_workspace_media", {
      workspace: "C:\\work",
      relative: "clip.mp4",
    });
  });

  it("resolves the html provider", () => {
    expect(
      resolvePreviewProvider(meta("html", "text/html", "app.html")).id,
    ).toBe("html");
  });

  it("loads html through prepare_workspace_html", async () => {
    invokeMock.mockResolvedValue("http://127.0.0.1:9999/ticket/");
    const provider = resolvePreviewProvider(meta("html", "text/html", "app.html"));

    await expect(
      provider.load({
        meta: meta("html", "text/html", "app.html"),
        workspace: "G:/w",
      }),
    ).resolves.toEqual({ url: "http://127.0.0.1:9999/ticket/" });
    expect(invokeMock).toHaveBeenCalledWith("prepare_workspace_html", {
      workspace: "G:/w",
      relative: "app.html",
    });
  });

  it("releases the html scope", async () => {
    invokeMock.mockResolvedValue(undefined);

    await releaseWorkspaceHtml();

    expect(invokeMock).toHaveBeenCalledWith("release_workspace_html");
  });

  it("releases the media scope", async () => {
    invokeMock.mockResolvedValue(undefined);

    await releaseWorkspaceMedia();

    expect(invokeMock).toHaveBeenCalledWith("release_workspace_media");
  });

  it("loads a file by reading its metadata first", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_workspace_file_meta") {
        return meta("markdown", "text/markdown", "README.md");
      }
      if (command === "read_workspace_file") {
        return "# hi";
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const result = await loadPreviewForFile("G:/w", "README.md");

    expect(result.meta.kind).toBe("markdown");
    expect(result.provider.id).toBe("markdown");
    expect(result.payload).toEqual({ content: "# hi" });
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual([
      "read_workspace_file_meta",
      "read_workspace_file",
    ]);
  });

  it("caches text previews by path and mtime", async () => {
    let mtime = 1;
    let reads = 0;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_workspace_file_meta") {
        return { ...meta("text", "text/plain", "a.txt"), mtimeMs: mtime };
      }
      if (command === "read_workspace_file") {
        reads += 1;
        return "hello";
      }
      throw new Error(`unexpected command: ${command}`);
    });

    await loadPreviewForFile("G:/w", "a.txt");
    await loadPreviewForFile("G:/w", "a.txt");
    expect(reads).toBe(1);

    mtime = 2;
    await loadPreviewForFile("G:/w", "a.txt");
    expect(reads).toBe(2);
  });

  it("deduplicates concurrent loads", async () => {
    let release: (value: string) => void = () => {};
    let reads = 0;
    const content = new Promise<string>((resolve) => {
      release = resolve;
    });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_workspace_file_meta") {
        return meta("text", "text/plain", "a.txt");
      }
      if (command === "read_workspace_file") {
        reads += 1;
        return content;
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const first = loadPreviewForFile("G:/w", "a.txt");
    const second = loadPreviewForFile("G:/w", "a.txt");
    await new Promise((resolve) => setTimeout(resolve, 0));
    release("hello");

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ payload: { content: "hello" } }),
      expect.objectContaining({ payload: { content: "hello" } }),
    ]);
    expect(reads).toBe(1);
  });

  it("requests a bounded thumbnail for images", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_workspace_file_meta") {
        return meta("image", "image/png", "wide.png");
      }
      if (command === "read_workspace_image") {
        return "data:image/png;base64,AAAA";
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const result = await loadPreviewForFile("G:/w", "wide.png");

    expect(result.payload).toEqual({ image: "data:image/png;base64,AAAA" });
    expect(invokeMock).toHaveBeenCalledWith("read_workspace_image", {
      workspace: "G:/w",
      relative: "wide.png",
      maxDimension: IMAGE_PREVIEW_MAX_DIMENSION,
    });
  });

  it("cancels an in-flight text read and rejects with AbortError", async () => {
    let resolveRead: (value: string) => void = () => {};
    const read = new Promise<string>((resolve) => {
      resolveRead = resolve;
    });
    invokeMock.mockImplementation((command: string, args?: unknown) => {
      if (command === "read_workspace_file_meta") {
        return Promise.resolve(meta("text", "text/plain", "a.txt"));
      }
      if (command === "read_workspace_file") {
        expect(args).toMatchObject({ requestId: expect.any(String) });
        return read;
      }
      if (command === "cancel_workspace_read") {
        expect(args).toMatchObject({ requestId: expect.any(String) });
        return Promise.resolve(true);
      }
      return Promise.reject(new Error(`unexpected command: ${command}`));
    });

    const controller = new AbortController();
    const pending = loadPreviewForFile("G:/w", "a.txt", {
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(invokeMock).toHaveBeenCalledWith(
      "cancel_workspace_read",
      expect.objectContaining({ requestId: expect.any(String) }),
    );
    resolveRead("late");
  });

  it("does not start a read when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      loadPreviewForFile("G:/w", "a.txt", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("does not cache media previews", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_workspace_file_meta") {
        return meta("video", "video/mp4", "clip.mp4");
      }
      if (command === "prepare_workspace_media") {
        return "C:\\work\\clip.mp4";
      }
      throw new Error(`unexpected command: ${command}`);
    });

    await loadPreviewForFile("G:/w", "clip.mp4");
    await loadPreviewForFile("G:/w", "clip.mp4");

    expect(
      invokeMock.mock.calls.filter(
        ([command]) => command === "prepare_workspace_media",
      ),
    ).toHaveLength(2);
  });
});

describe("remote preview registry", () => {
  function entry(name: string, overrides: Record<string, unknown> = {}) {
    return {
      name,
      path: `/srv/proj/${name}`,
      longname: "-rw-r--r-- 1 u u 5 Jan 1 00:00",
      isDir: false,
      size: 5,
      mtimeMs: 1_700_000_000_000,
      ...overrides,
    };
  }

  function commands(): string[] {
    return invokeMock.mock.calls.map(([command]) => String(command));
  }

  it("stats through the remote command and never asks the local one", async () => {
    // `read_workspace_file_meta` is local-scope only, so aiming it at a remote path
    // would be a refusal rather than a metadata read.
    invokeMock.mockResolvedValueOnce(entry("main.rs"));
    const result = await readFileMeta("/srv/proj", "/srv/proj/main.rs", {
      remote: "p1",
    });
    expect(invokeMock).toHaveBeenCalledWith("remote_fs_stat", {
      profileId: "p1",
      path: "/srv/proj/main.rs",
    });
    expect(commands()).not.toContain("read_workspace_file_meta");
    expect(result).toMatchObject({ kind: "text", mime: "text/plain" });
  });

  it("reads a remote text body through the remote command", async () => {
    invokeMock.mockResolvedValueOnce({ path: "/srv/proj/a.md", text: "# hi" });
    const loaded = await loadPreviewForMeta(
      "/srv/proj",
      remoteFileMeta(entry("a.md")),
      { remote: "p1" },
    );
    expect(invokeMock).toHaveBeenCalledWith("remote_fs_read_text", {
      profileId: "p1",
      path: "/srv/proj/a.md",
    });
    expect(loaded.payload).toEqual({ content: "# hi" });
  });

  it("fetches no content for a metadata-only remote file", async () => {
    invokeMock.mockResolvedValue(entry("shot.png"));
    const loaded = await loadPreviewForFile("/srv/proj", "/srv/proj/shot.png", {
      remote: "p1",
    });
    expect(loaded.meta).toMatchObject({ kind: "binary", mime: "image/png" });
    expect(commands()).toEqual(["remote_fs_stat"]);
  });

  it("surfaces the backend refusal verbatim", async () => {
    // Oversized or non-UTF-8 files have no partial body; the sanitized Chinese
    // string is the whole message and must not be re-wrapped.
    invokeMock.mockRejectedValueOnce(
      new Error("文件超出可预览大小（200 KB）"),
    );
    // Exact message, not a substring: `toThrow("…")` also passes on a re-wrapped
    // "预览失败：文件超出可预览大小（200 KB）". The command list is separate cover:
    // `registry.ts` picks the command from `options.remote` alone, with no store
    // gate in the way, so it pins that the read was asked for under the remote name
    // and not a local one — `mockRejectedValueOnce` fires on whichever invoke runs
    // first, so it cannot show that on its own.
    const failure = await loadPreviewForMeta(
      "/srv/proj",
      remoteFileMeta(entry("big.log")),
      { remote: "p1" },
    ).catch((error: unknown) => error);
    expect((failure as Error).message).toBe("文件超出可预览大小（200 KB）");
    expect(commands()).toEqual(["remote_fs_read_text"]);
  });

  it("keys a cached remote body by profile", async () => {
    // A reconnect can hand the same-looking path to a different host, so a body
    // cached under one profile must not answer for another.
    invokeMock.mockResolvedValue({ path: "/srv/proj/a.txt", text: "from p1" });
    const meta = remoteFileMeta(entry("a.txt"));
    const first = await loadPreviewForMeta("/srv/proj", meta, {
      remote: "p1",
    });
    expect(first.payload).toEqual({ content: "from p1" });
    invokeMock.mockClear();
    invokeMock.mockResolvedValue({ path: "/srv/proj/a.txt", text: "from p2" });
    const second = await loadPreviewForMeta("/srv/proj", meta, {
      remote: "p2",
    });
    expect(second.payload).toEqual({ content: "from p2" });
    expect(commands()).toEqual(["remote_fs_read_text"]);
    const reused = await loadPreviewForMeta("/srv/proj", meta, {
      remote: "p2",
    });
    expect(reused).toBe(second);
    expect(commands()).toEqual(["remote_fs_read_text"]);
  });

  it("offers markup as text rather than metadata", () => {
    // FR-007 covers these: `remote_fs_read_text` returns them, so classifying
    // them unreadable would make a web repo unbrowseable at its most common files.
    expect(remoteFileMeta(entry("index.html"))).toMatchObject({
      kind: "text",
      mime: "text/plain",
    });
    expect(remoteFileMeta(entry("icon.svg"))).toMatchObject({ kind: "text" });
    expect(remoteFileMeta(entry("page.HTM"))).toMatchObject({ kind: "text" });
    expect(remoteFileMeta(entry("notes.md"))).toMatchObject({
      kind: "markdown",
      mime: "text/markdown",
    });
    expect(remoteFileMeta(entry("doc.pdf"))).toMatchObject({
      kind: "binary",
      mime: "application/pdf",
    });
  });
});
