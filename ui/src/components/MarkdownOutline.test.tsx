import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MarkdownOutline } from "./MarkdownOutline";

afterEach(cleanup);

const content = ["# Guide", "", "intro", "", "## Install", "", "steps"].join(
  "\n",
);

describe("MarkdownOutline", () => {
  it("lists headings and jumps to their line", () => {
    const onSelect = vi.fn();
    render(
      <MarkdownOutline
        path="README.md"
        content={content}
        onSelect={onSelect}
        onAttach={() => {}}
      />,
    );

    expect(screen.getByText("Guide")).toBeInTheDocument();
    expect(screen.getByText("Install")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    expect(onSelect).toHaveBeenCalledWith(5);
  });

  it("attaches a single section", () => {
    const onAttach = vi.fn();
    render(
      <MarkdownOutline
        path="README.md"
        content={content}
        onSelect={() => {}}
        onAttach={onAttach}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: "添加本节" })[1]);

    expect(onAttach).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Install", line: 5 }),
    );
  });
});
