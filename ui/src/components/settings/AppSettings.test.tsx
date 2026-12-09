import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { storeState, invokeMock } = vi.hoisted(() => ({
  storeState: {
    listApps: vi.fn(),
    importApp: vi.fn(),
    exportApp: vi.fn(),
    deleteApp: vi.fn(),
    workspace: "G:\\work",
  },
  invokeMock: vi.fn(),
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { AppSettings } from "./AppSettings";

const clock = {
  uri: "ui://apps/clock",
  name: "Clock",
  description: "A simple clock",
  deletable: false,
};

const notes = {
  uri: "ui://apps/notes",
  name: "Notes",
  description: "Quick notes",
  deletable: true,
};

describe("AppSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    for (const fn of [storeState.listApps, storeState.importApp, storeState.exportApp, storeState.deleteApp, invokeMock]) {
      fn.mockReset();
    }
    storeState.listApps.mockResolvedValue([clock, notes]);
    storeState.importApp.mockResolvedValue("Notes");
    storeState.exportApp.mockResolvedValue("<html>app</html>");
    storeState.deleteApp.mockResolvedValue(undefined);
    invokeMock.mockImplementation((command: string) =>
      command === "read_app_store"
        ? Promise.resolve("null")
        : command === "prepare_app_html"
          ? Promise.resolve("http://127.0.0.1:9/ticket/")
          : Promise.resolve(undefined),
    );
  });

  afterEach(cleanup);

  it("lists apps and only offers delete for deletable ones", async () => {
    render(<AppSettings />);

    expect(await screen.findByText("Clock")).toBeInTheDocument();
    expect(screen.getByText("Notes")).toBeInTheDocument();
    expect(screen.getByText("可删除")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "删除 Clock" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "删除 Notes" }),
    ).toBeInTheDocument();
  });

  it("filters apps by name or description", async () => {
    render(<AppSettings />);
    await screen.findByText("Clock");

    fireEvent.change(screen.getByLabelText("搜索应用…"), {
      target: { value: "notes" },
    });

    expect(screen.getByText("Notes")).toBeInTheDocument();
    expect(screen.queryByText("Clock")).not.toBeInTheDocument();
  });

  it("imports app HTML", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AppSettings />);
    await screen.findByText("Clock");

    fireEvent.click(screen.getByRole("button", { name: "导入应用" }));
    fireEvent.change(screen.getByLabelText("应用 HTML"), {
      target: { value: "<html>new app</html>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() =>
      expect(storeState.importApp).toHaveBeenCalledWith(
        "<html>new app</html>",
      ),
    );
    expect(await screen.findByText("已导入应用“Notes”")).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("cancels importing app HTML", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AppSettings />);
    await screen.findByText("Clock");

    fireEvent.click(screen.getByRole("button", { name: "导入应用" }));
    fireEvent.change(screen.getByLabelText("应用 HTML"), {
      target: { value: "<html>new app</html>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(storeState.importApp).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("exports an app to the workspace", async () => {
    render(<AppSettings />);
    await screen.findByText("Clock");

    fireEvent.click(screen.getByRole("button", { name: "导出 Clock" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("write_workspace_file", {
        workspace: "G:\\work",
        relative: "Clock.html",
        content: "<html>app</html>",
      }),
    );
    expect(await screen.findByText("已导出到 Clock.html")).toBeInTheDocument();
  });

  it("previews an app through the local preview server", async () => {
    render(<AppSettings />);
    await screen.findByText("Clock");

    fireEvent.click(screen.getByRole("button", { name: "预览 Clock" }));

    const frame = await screen.findByTitle("Clock");
    expect(frame.tagName).toBe("IFRAME");
    expect(invokeMock).toHaveBeenCalledWith("prepare_app_html", {
      name: "Clock",
      html: "<html>app</html>",
    });
    expect(frame.getAttribute("src")).toBe("http://127.0.0.1:9/ticket/");
    expect(frame.getAttribute("sandbox")).toContain("allow-same-origin");

    fireEvent.click(screen.getByRole("button", { name: "关闭预览" }));
    expect(invokeMock).toHaveBeenCalledWith("release_app_html");
  });

  it("deletes a deletable app after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AppSettings />);
    await screen.findByText("Notes");

    fireEvent.click(screen.getByRole("button", { name: "删除 Notes" }));

    await waitFor(() =>
      expect(storeState.deleteApp).toHaveBeenCalledWith("Notes"),
    );
    confirm.mockRestore();
  });
});
