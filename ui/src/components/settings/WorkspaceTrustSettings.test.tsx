import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

vi.mock("../../platform/policy", () => ({
  getPlatformCapabilities: () => ({ desktop: true }),
}));

import { WorkspaceTrustSettings } from "./WorkspaceTrustSettings";

describe("WorkspaceTrustSettings", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "list_workspace_trust") {
        return Promise.resolve([
          { path: "G:\\trusted", trust: "trusted" },
          { path: "G:\\blocked", trust: "untrusted" },
        ]);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("lists entries and revokes trust", async () => {
    render(<WorkspaceTrustSettings />);

    expect(await screen.findByText("G:\\trusted")).toBeTruthy();
    expect(screen.getByText("G:\\blocked")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "撤销信任" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("set_workspace_trust", {
        workspace: "G:\\trusted",
        trusted: false,
      }),
    );
  });

  it("reports an empty registry", async () => {
    invoke.mockImplementation((command: string) =>
      command === "list_workspace_trust"
        ? Promise.resolve([])
        : Promise.resolve(undefined),
    );
    render(<WorkspaceTrustSettings />);

    expect(await screen.findByText("暂无工作区信任记录。")).toBeTruthy();
  });
});
