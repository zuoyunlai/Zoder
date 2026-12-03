import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkspaceBar } from "./WorkspaceBar";

describe("WorkspaceBar", () => {
  afterEach(cleanup);

  it("shows the directory name and full path, and picks on click", () => {
    const onPick = vi.fn();
    render(
      <WorkspaceBar
        workspace="C:/work/proj"
        disabled={false}
        onPick={onPick}
      />,
    );

    expect(screen.getByText("proj")).toBeInTheDocument();
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      "C:/work/proj",
    );

    fireEvent.click(screen.getByRole("button"));
    expect(onPick).toHaveBeenCalled();
  });

  it("does not pick while disabled", () => {
    const onPick = vi.fn();
    render(
      <WorkspaceBar workspace="C:/work/proj" disabled onPick={onPick} />,
    );

    fireEvent.click(screen.getByRole("button"));
    expect(onPick).not.toHaveBeenCalled();
  });
});
