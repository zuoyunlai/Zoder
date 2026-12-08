import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { RightDock, isRightMode } from "./RightDock";

const props = {
  workspace: "G:\\work",
  listDir: async () => [],
  selectedFile: null,
  fileContent: null,
  fileError: null,
  onOpenFile: () => {},
  onCloseFile: () => {},
  onClosePanel: () => {},
  items: [],
  previewUrl: null,
  onClosePreview: () => {},
  desktop: true,
};

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

describe("RightDock companion mode", () => {
  it("renders the companion panel in companion mode", async () => {
    invokeMock.mockResolvedValue('<button data-choice="a">A</button>');

    render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);

    expect(await screen.findByText("可视化选项")).toBeInTheDocument();
  });

  it("shows a hint when there is no companion screen", async () => {
    invokeMock.mockRejectedValue(new Error("not found"));

    render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);

    expect(
      await screen.findByText(/还没有可视化屏幕/),
    ).toBeInTheDocument();
  });

  it("switches to companion mode from home", () => {
    const onModeChange = vi.fn();

    render(<RightDock {...props} mode="home" onModeChange={onModeChange} />);
    fireEvent.click(screen.getByText("可视化"));

    expect(onModeChange).toHaveBeenCalledWith("companion");
  });

  it("accepts companion as a persisted mode", () => {
    expect(isRightMode("companion")).toBe(true);
    expect(isRightMode("nope")).toBe(false);
  });

  it("lets the companion iframe fill the dock", async () => {
    invokeMock.mockResolvedValue('<button data-choice="a">A</button>');

    render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);
    const frame = await screen.findByTitle("可视化选项");

    expect(frame.className).toContain("flex-1");
    expect(frame.className).not.toContain("h-[360px]");
  });
});
