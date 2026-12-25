import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  FEATURE_DEFINITIONS,
  isFeatureEnabled,
  setFeatureEnabled,
} from "../../features";
import { setExtensionDisabled } from "../../extensionPoints/disabled";
import { extensionRegistry } from "../../extensionPoints/registry";
import { FeatureSettings } from "./FeatureSettings";

describe("FeatureSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({
      version: 1,
      activeId: "bundled",
      profiles: [],
    });
    for (const feature of FEATURE_DEFINITIONS) {
      setFeatureEnabled(feature.id, feature.defaultValue);
    }
  });

  afterEach(() => {
    setExtensionDisabled("test.extension", false);
    cleanup();
  });

  it("lists every feature", () => {
    render(<FeatureSettings />);

    for (const feature of FEATURE_DEFINITIONS) {
      expect(
        screen.getByRole("checkbox", { name: feature.label }),
      ).toBeInTheDocument();
    }
  });

  it("toggles a kill switch", async () => {
    render(<FeatureSettings />);
    const toggle = screen.getByRole("checkbox", { name: "本地控制 API" });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    expect(isFeatureEnabled("LocalControl")).toBe(false);
    expect(toggle).not.toBeChecked();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("features_set", {
        flags: expect.objectContaining({ LocalControl: false }),
      }),
    );
    setFeatureEnabled("LocalControl", true);
  });

  it("toggles a registered extension point", () => {
    const dispose = extensionRegistry.register({
      id: "test.extension",
      point: "tool.result",
      value: null,
    });
    setExtensionDisabled("test.extension", false);

    render(<FeatureSettings />);

    const toggle = screen.getByRole("checkbox", { name: "test.extension" });
    expect(toggle).toBeChecked();
    expect(screen.getByText("tool.result")).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(extensionRegistry.disabled()).toContain("test.extension");
    expect(
      screen.getByRole("checkbox", { name: "test.extension" }),
    ).not.toBeChecked();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "test.extension" }),
    );

    expect(extensionRegistry.disabled()).not.toContain("test.extension");
    dispose();
  });

  it("switches back to the bundled backend before turning external backends off", async () => {
    setFeatureEnabled("ExternalBackend", true);

    render(<FeatureSettings />);
    const toggle = screen.getByRole("checkbox", { name: "外部 ACP 后端" });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() => expect(isFeatureEnabled("ExternalBackend")).toBe(false));
    expect(invokeMock).toHaveBeenCalledWith("backend_select", {
      id: "bundled",
    });
    expect(screen.getByRole("checkbox", { name: "外部 ACP 后端" })).not.toBeChecked();
  });

  it("keeps external backends on when the switch back fails", async () => {
    setFeatureEnabled("ExternalBackend", true);
    invokeMock.mockRejectedValue(new Error("应用正在退出"));

    render(<FeatureSettings />);
    fireEvent.click(screen.getByRole("checkbox", { name: "外部 ACP 后端" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "无法切换到 goose（内置）：应用正在退出；外部后端开关保持开启。",
    );
    expect(isFeatureEnabled("ExternalBackend")).toBe(true);
    expect(
      screen.getByRole("checkbox", { name: "外部 ACP 后端" }),
    ).toBeChecked();
  });

  it("turns external backends on without touching the runtime", async () => {
    setFeatureEnabled("ExternalBackend", false);
    render(<FeatureSettings />);

    fireEvent.click(screen.getByRole("checkbox", { name: "外部 ACP 后端" }));

    expect(isFeatureEnabled("ExternalBackend")).toBe(true);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("features_set", {
        flags: expect.objectContaining({ ExternalBackend: true }),
      }),
    );
    const commands = invokeMock.mock.calls.map(([command]) => command);
    expect(commands).not.toContain("backend_select");
  });

  it("groups switches into recommended, advanced and experimental", () => {
    render(<FeatureSettings />);

    expect(
      screen.getByRole("region", { name: "推荐" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "高级" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "实验" })).toBeInTheDocument();
    // Recommended switches are on by default; experimental stays off.
    expect(
      screen.getByRole("checkbox", { name: "多后端并发" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "终端托管后端" }),
    ).not.toBeChecked();
    expect(
      screen.getAllByText(
        "立即生效；开启后仍受工作区信任、命令审批与密钥规则约束。",
      ).length,
    ).toBe(FEATURE_DEFINITIONS.length);
  });

  it("shows an error when the backend feature sync fails", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "features_set") throw new Error("disk full");
      return { version: 1, activeId: "bundled", profiles: [] };
    });
    render(<FeatureSettings />);
    fireEvent.click(screen.getByRole("checkbox", { name: "本地控制 API" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "无法同步功能开关到后端：disk full",
    );
    setFeatureEnabled("LocalControl", true);
  });
});
