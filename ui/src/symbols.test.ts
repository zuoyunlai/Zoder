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
  fileOutline,
  indexWorkspaceSymbols,
  searchWorkspaceSymbols,
  symbolKindLabel,
  updateWorkspaceFile,
} from "./symbols";

afterEach(() => {
  invokeMock.mockReset();
  isTauriMock.mockReturnValue(true);
});

describe("symbolKindLabel", () => {
  it("maps known kinds and falls back to the raw kind", () => {
    expect(symbolKindLabel("function")).toBe("函数");
    expect(symbolKindLabel("struct")).toBe("结构体");
    expect(symbolKindLabel("unknown-kind")).toBe("unknown-kind");
  });
});

describe("workspace symbol wrappers", () => {
  it("indexes a workspace", async () => {
    const symbols = [
      { name: "main", kind: "function", file: "src/main.rs", line: 3, signature: "fn main()" },
    ];
    invokeMock.mockResolvedValue(symbols);

    await expect(indexWorkspaceSymbols("G:/repo")).resolves.toEqual(symbols);
    expect(invokeMock).toHaveBeenCalledWith("index_workspace", {
      workspace: "G:/repo",
    });
  });

  it("searches with the default limit", async () => {
    invokeMock.mockResolvedValue([]);

    await searchWorkspaceSymbols("G:/repo", "main");
    expect(invokeMock).toHaveBeenCalledWith("search_symbols", {
      workspace: "G:/repo",
      query: "main",
      limit: 40,
    });
  });

  it("requests a file outline", async () => {
    invokeMock.mockResolvedValue([]);

    await fileOutline("G:/repo", "src/main.rs");
    expect(invokeMock).toHaveBeenCalledWith("file_outline", {
      workspace: "G:/repo",
      relative: "src/main.rs",
    });
  });

  it("updates a single workspace file", async () => {
    invokeMock.mockResolvedValue(undefined);

    await updateWorkspaceFile("G:/repo", "src/main.rs");
    expect(invokeMock).toHaveBeenCalledWith("update_workspace_file", {
      workspace: "G:/repo",
      relative: "src/main.rs",
    });
  });

  it("returns empty results outside Tauri", async () => {
    isTauriMock.mockReturnValue(false);

    await expect(indexWorkspaceSymbols("G:/repo")).resolves.toEqual([]);
    await expect(searchWorkspaceSymbols("G:/repo", "main")).resolves.toEqual([]);
    await expect(fileOutline("G:/repo", "src/main.rs")).resolves.toEqual([]);
    await updateWorkspaceFile("G:/repo", "src/main.rs");
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
