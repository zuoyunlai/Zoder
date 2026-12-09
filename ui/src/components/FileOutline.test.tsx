import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setFeatureEnabled } from "../features";
import { fileDiagnostics } from "../lsp";
import {
  configurePlatformCapabilities,
  resetPlatformCapabilities,
} from "../platform/policy";
import { fileOutline } from "../symbols";
import { FileOutline } from "./FileOutline";

vi.mock("../symbols", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../symbols")>();
  return { ...actual, fileOutline: vi.fn() };
});

vi.mock("../lsp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lsp")>();
  return { ...actual, fileDiagnostics: vi.fn() };
});

const { listenMock } = vi.hoisted(() => ({ listenMock: vi.fn() }));

vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

describe("FileOutline", () => {
  afterEach(() => {
    cleanup();
    resetPlatformCapabilities();
  });

  beforeEach(() => {
    configurePlatformCapabilities({ workspaceFiles: true });
    setFeatureEnabled("LspDiagnostics", false);
    listenMock.mockReset();
    listenMock.mockImplementation(async () => () => {});
    vi.mocked(fileDiagnostics).mockResolvedValue({
      available: false,
      server: null,
      diagnostics: [],
    });
  });

  it("lists symbols and jumps to their lines", async () => {
    vi.mocked(fileOutline).mockResolvedValue([
      {
        name: "greet",
        kind: "function",
        file: "src/app.ts",
        line: 12,
        signature: "export function greet()",
      },
      {
        name: "User",
        kind: "class",
        file: "src/app.ts",
        line: 5,
        signature: "class User",
      },
    ]);
    const onSelect = vi.fn();
    render(
      <FileOutline
        workspace="C:\\work"
        path="src/app.ts"
        onSelect={onSelect}
      />,
    );

    expect(await screen.findByText("greet")).toBeInTheDocument();
    expect(screen.getByText("User")).toBeInTheDocument();
    expect(screen.getByText("函数")).toBeInTheDocument();
    expect(screen.getByText("类")).toBeInTheDocument();
    fireEvent.click(screen.getByText("greet"));
    expect(onSelect).toHaveBeenCalledWith(12);
  });

  it("refreshes the outline on demand", async () => {
    vi.mocked(fileOutline)
      .mockResolvedValueOnce([
        {
          name: "old",
          kind: "function",
          file: "src/app.ts",
          line: 1,
          signature: "fn old()",
        },
      ])
      .mockResolvedValueOnce([
        {
          name: "fresh",
          kind: "function",
          file: "src/app.ts",
          line: 2,
          signature: "fn fresh()",
        },
      ]);
    render(
      <FileOutline
        workspace="C:\\work"
        path="src/app.ts"
        onSelect={() => {}}
      />,
    );

    expect(await screen.findByText("old")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "刷新大纲" }));
    expect(await screen.findByText("fresh")).toBeInTheDocument();
    expect(screen.queryByText("old")).not.toBeInTheDocument();
  });

  it("filters symbols by name or kind", async () => {
    vi.mocked(fileOutline).mockResolvedValue([
      {
        name: "greet",
        kind: "function",
        file: "src/app.ts",
        line: 12,
        signature: "export function greet()",
      },
      {
        name: "User",
        kind: "class",
        file: "src/app.ts",
        line: 5,
        signature: "class User",
      },
    ]);
    render(
      <FileOutline
        workspace="C:\\work"
        path="src/app.ts"
        onSelect={() => {}}
      />,
    );

    expect(await screen.findByText("greet")).toBeInTheDocument();
    const filter = screen.getByPlaceholderText("筛选符号");

    fireEvent.change(filter, { target: { value: "user" } });
    expect(screen.getByText("User")).toBeInTheDocument();
    expect(screen.queryByText("greet")).not.toBeInTheDocument();

    fireEvent.change(filter, { target: { value: "函数" } });
    expect(screen.getByText("greet")).toBeInTheDocument();
    expect(screen.queryByText("User")).not.toBeInTheDocument();

    fireEvent.change(filter, { target: { value: "" } });
    expect(screen.getByText("greet")).toBeInTheDocument();
    expect(screen.getByText("User")).toBeInTheDocument();
  });

  it("renders nothing when the outline is empty", async () => {
    vi.mocked(fileOutline).mockResolvedValue([]);
    const { container } = render(
      <FileOutline
        workspace="C:\\work"
        path="src/empty.ts"
        onSelect={() => {}}
      />,
    );

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("renders nothing when the file type is unsupported", async () => {
    vi.mocked(fileOutline).mockRejectedValue(new Error("unsupported"));
    const { container } = render(
      <FileOutline
        workspace="C:\\work"
        path="README.md"
        onSelect={() => {}}
      />,
    );

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("queries the language server only when enabled", async () => {
    vi.mocked(fileOutline).mockResolvedValue([
      {
        name: "greet",
        kind: "function",
        file: "src/main.rs",
        line: 3,
        signature: "fn greet()",
      },
    ]);

    render(
      <FileOutline
        workspace="C:\\work"
        path="src/main.rs"
        onSelect={() => {}}
      />,
    );

    expect(await screen.findByText("greet")).toBeInTheDocument();
    expect(fileDiagnostics).not.toHaveBeenCalled();
  });

  it("lists diagnostics and jumps to their lines", async () => {
    setFeatureEnabled("LspDiagnostics", true);
    vi.mocked(fileOutline).mockResolvedValue([]);
    vi.mocked(fileDiagnostics).mockResolvedValue({
      available: true,
      server: "rust-analyzer",
      diagnostics: [
        {
          line: 4,
          column: 9,
          severity: "error",
          message: "mismatched types",
          source: "rustc",
        },
        {
          line: 7,
          column: 1,
          severity: "warning",
          message: "unused variable",
        },
      ],
    });
    const onSelect = vi.fn();
    render(
      <FileOutline
        workspace="C:\\work"
        path="src/main.rs"
        onSelect={onSelect}
      />,
    );

    expect(await screen.findByText("问题")).toBeInTheDocument();
    expect(screen.getByText("mismatched types")).toBeInTheDocument();
    expect(screen.getByText("unused variable")).toBeInTheDocument();
    expect(screen.getByText("rust-analyzer")).toBeInTheDocument();

    fireEvent.click(screen.getByText("mismatched types"));
    expect(onSelect).toHaveBeenCalledWith(4);
  });

  it("hides problems when no language server is available", async () => {
    setFeatureEnabled("LspDiagnostics", true);
    vi.mocked(fileOutline).mockResolvedValue([
      {
        name: "greet",
        kind: "function",
        file: "src/main.rs",
        line: 3,
        signature: "fn greet()",
      },
    ]);

    render(
      <FileOutline
        workspace="C:\\work"
        path="src/main.rs"
        onSelect={() => {}}
      />,
    );

    expect(await screen.findByText("greet")).toBeInTheDocument();
    await waitFor(() => expect(fileDiagnostics).toHaveBeenCalled());
    expect(screen.queryByText("问题")).not.toBeInTheDocument();
  });

  it("refreshes diagnostics when another source file changes", async () => {
    setFeatureEnabled("LspDiagnostics", true);
    vi.mocked(fileOutline).mockResolvedValue([
      {
        name: "greet",
        kind: "function",
        file: "src/main.rs",
        line: 3,
        signature: "fn greet()",
      },
    ]);
    let handler: ((event: { payload: string[] }) => void) | undefined;
    listenMock.mockImplementation(
      async (_name: string, callback: typeof handler) => {
        handler = callback;
        return () => {};
      },
    );
    render(
      <FileOutline
        workspace={"C:\\work"}
        path="src/main.rs"
        onSelect={() => {}}
      />,
    );

    await waitFor(() => expect(handler).toBeDefined());
    await waitFor(() => expect(fileDiagnostics).toHaveBeenCalled());
    vi.mocked(fileDiagnostics).mockClear();

    handler?.({ payload: ["src/other.rs"] });

    await waitFor(() =>
      expect(fileDiagnostics).toHaveBeenCalledWith(
        "C:\\work",
        "src/main.rs",
        undefined,
        true,
      ),
    );
  });

  it("forces a fresh diagnostics pass from the refresh button", async () => {
    setFeatureEnabled("LspDiagnostics", true);
    vi.mocked(fileOutline).mockResolvedValue([
      {
        name: "greet",
        kind: "function",
        file: "src/main.rs",
        line: 3,
        signature: "fn greet()",
      },
    ]);
    vi.mocked(fileDiagnostics).mockClear();
    vi.mocked(fileDiagnostics).mockResolvedValue({
      available: true,
      server: "rust-analyzer",
      diagnostics: [],
    });
    render(
      <FileOutline
        workspace="C:\\work"
        path="src/main.rs"
        onSelect={() => {}}
      />,
    );

    await waitFor(() => expect(fileDiagnostics).toHaveBeenCalled());
    expect(
      vi.mocked(fileDiagnostics).mock.calls.at(-1)?.[3],
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "刷新大纲" }));

    await waitFor(() =>
      expect(vi.mocked(fileDiagnostics).mock.calls.at(-1)?.[3]).toBe(true),
    );
  });
});
