import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ExtensionBoundary } from "./ExtensionBoundary";

function Boom(): never {
  throw new Error("extension crashed");
}

describe("ExtensionBoundary", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the surrounding tool card when an extension throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <div>
        <span>card body</span>
        <ExtensionBoundary extensionId="broken">
          <Boom />
        </ExtensionBoundary>
      </div>,
    );

    expect(screen.getByText("card body")).toBeInTheDocument();
    expect(screen.queryByText("extension crashed")).not.toBeInTheDocument();
  });

  it("renders children when the extension is healthy", () => {
    render(
      <ExtensionBoundary extensionId="healthy">
        <span>extension output</span>
      </ExtensionBoundary>,
    );

    expect(screen.getByText("extension output")).toBeInTheDocument();
  });
});
