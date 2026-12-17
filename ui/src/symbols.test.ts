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
  updateWorkspaceFiles,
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
  it("indexes a workspace without transferring the symbol table", async () => {
    invokeMock.mockResolvedValue(3);

    await expect(indexWorkspaceSymbols("G:/repo")).resolves.toBeUndefined();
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

  it("updates several workspace files in one invocation", async () => {
    invokeMock.mockResolvedValue(undefined);

    await updateWorkspaceFiles("G:/repo", ["src/a.rs", "src/b.rs", "src/c.rs"]);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("update_workspace_file", {
      workspace: "G:/repo",
      relative: "src/a.rs",
      relatives: ["src/b.rs", "src/c.rs"],
    });

    invokeMock.mockClear();
    await updateWorkspaceFiles("G:/repo", ["src/a.rs"]);
    expect(invokeMock).toHaveBeenCalledWith("update_workspace_file", {
      workspace: "G:/repo",
      relative: "src/a.rs",
    });
  });

  it("returns empty results outside Tauri", async () => {
    isTauriMock.mockReturnValue(false);

    await expect(indexWorkspaceSymbols("G:/repo")).resolves.toBeUndefined();
    await expect(searchWorkspaceSymbols("G:/repo", "main")).resolves.toEqual([]);
    await expect(fileOutline("G:/repo", "src/main.rs")).resolves.toEqual([]);
    await updateWorkspaceFile("G:/repo", "src/main.rs");
    await updateWorkspaceFiles("G:/repo", ["src/a.rs", "src/b.rs"]);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
