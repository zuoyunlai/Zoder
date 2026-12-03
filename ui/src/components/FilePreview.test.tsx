import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FilePreview } from "./FilePreview";

describe("FilePreview", () => {
  afterEach(cleanup);

  it("shows the path and content and closes", () => {
    const onClose = vi.fn();
    render(
      <FilePreview
        path="README.md"
        content={"hello\nworld"}
        onClose={onClose}
      />,
    );

    expect(screen.getByText("README.md")).toBeInTheDocument();
    expect(screen.getByText(/hello/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalled();
  });
});
