import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DiffView } from "./DiffView";

describe("DiffView", () => {
  afterEach(cleanup);

  it("renders the path and changed lines", () => {
    render(<DiffView path="src/a.ts" oldText={"a\nb\nc"} newText={"a\nx\nc"} />);

    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("-b")).toBeInTheDocument();
    expect(screen.getByText("+x")).toBeInTheDocument();
  });

  it("falls back to the path for oversized diffs", () => {
    const big = Array.from({ length: 2001 }, (_, index) => `line ${index}`).join(
      "\n",
    );

    render(<DiffView path="big.txt" oldText="a" newText={big} />);

    expect(screen.getByText("big.txt")).toBeInTheDocument();
    expect(screen.getByText("文件过大，仅显示路径")).toBeInTheDocument();
  });
});
