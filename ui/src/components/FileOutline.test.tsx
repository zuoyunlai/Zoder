import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { fileOutline } from "../symbols";
import { FileOutline } from "./FileOutline";

vi.mock("../symbols", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../symbols")>();
  return { ...actual, fileOutline: vi.fn() };
});

describe("FileOutline", () => {
  afterEach(cleanup);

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
});
