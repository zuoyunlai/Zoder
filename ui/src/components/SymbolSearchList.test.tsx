import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SymbolSearchList } from "./SymbolSearchList";

const symbols = [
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
];

describe("SymbolSearchList", () => {
  afterEach(cleanup);

  it("lists symbols and opens the clicked one", () => {
    const onOpen = vi.fn();
    render(<SymbolSearchList symbols={symbols} onOpen={onOpen} />);

    expect(screen.getByText("greet")).toBeInTheDocument();
    expect(screen.getByText("src/app.ts:12 · 函数")).toBeInTheDocument();
    fireEvent.click(screen.getByText("greet"));
    expect(onOpen).toHaveBeenCalledWith(symbols[0]);
  });

  it("shows an empty state", () => {
    render(<SymbolSearchList symbols={[]} onOpen={() => {}} />);

    expect(screen.getByText("没有匹配的符号")).toBeInTheDocument();
  });
});
