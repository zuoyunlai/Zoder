import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ResizeHandle } from "./ResizeHandle";

function renderHandle(
  side: "left" | "right",
  width: number,
  onChange = vi.fn(),
) {
  render(
    <ResizeHandle
      side={side}
      width={width}
      min={200}
      max={400}
      label="resize"
      onChange={onChange}
    />,
  );
  return { handle: screen.getByRole("separator", { name: "resize" }), onChange };
}

describe("ResizeHandle", () => {
  afterEach(cleanup);

  it("drag right grows the left sidebar", () => {
    const { handle, onChange } = renderHandle("left", 300);

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 150 });
    expect(onChange).toHaveBeenLastCalledWith(350);

    fireEvent.mouseMove(window, { clientX: 600 });
    expect(onChange).toHaveBeenLastCalledWith(400);

    fireEvent.mouseMove(window, { clientX: -500 });
    expect(onChange).toHaveBeenLastCalledWith(200);

    fireEvent.mouseUp(window);
  });

  it("drag left grows the right sidebar", () => {
    const { handle, onChange } = renderHandle("right", 300);

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 50 });

    expect(onChange).toHaveBeenLastCalledWith(350);
    fireEvent.mouseUp(window);
  });

  it("stops resizing after mouse up", () => {
    const { handle, onChange } = renderHandle("left", 300);

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseUp(window);
    fireEvent.mouseMove(window, { clientX: 300 });

    expect(onChange).not.toHaveBeenCalled();
  });
});
