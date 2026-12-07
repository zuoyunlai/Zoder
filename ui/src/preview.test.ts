import { afterEach, describe, expect, it, vi } from "vitest";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import {
  closePreview,
  detectLocalPreviewUrl,
  openPreview,
  previewStatus,
} from "./preview";

afterEach(() => {
  invokeMock.mockReset();
  isTauriMock.mockReturnValue(true);
});

describe("detectLocalPreviewUrl", () => {
  it("finds localhost and loopback URLs", () => {
    expect(
      detectLocalPreviewUrl("ready on http://localhost:5173/ now"),
    ).toEqual({ url: "http://localhost:5173/", port: 5173 });
    expect(
      detectLocalPreviewUrl("open http://127.0.0.1:3000/app?x=1"),
    ).toEqual({ url: "http://127.0.0.1:3000/app?x=1", port: 3000 });
  });

  it("ignores remote or invalid URLs", () => {
    expect(detectLocalPreviewUrl("see https://example.com:443/")).toBeNull();
    expect(detectLocalPreviewUrl("http://localhost:0/")).toBeNull();
    expect(detectLocalPreviewUrl("no url here")).toBeNull();
  });
});

describe("preview wrappers", () => {
  it("invokes the preview commands", async () => {
    invokeMock.mockResolvedValue({ url: "http://127.0.0.1:1/t/", port: 5173, ticket: "t" });

    await expect(openPreview(5173)).resolves.toMatchObject({ port: 5173 });
    expect(invokeMock).toHaveBeenCalledWith("preview_open", { port: 5173 });

    invokeMock.mockResolvedValue(null);
    await expect(previewStatus()).resolves.toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("preview_status");

    await closePreview();
    expect(invokeMock).toHaveBeenCalledWith("preview_close");
  });

  it("does nothing outside Tauri", async () => {
    isTauriMock.mockReturnValue(false);
    await expect(openPreview(5173)).resolves.toBeNull();
    await closePreview();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
