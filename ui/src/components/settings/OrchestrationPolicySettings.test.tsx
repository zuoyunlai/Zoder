import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrchestrationPolicySettings } from "./OrchestrationPolicySettings";
import { setFeatureEnabled } from "../../features";
import type { DelegateLimits } from "../../orchestrationPolicy";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => true,
}));

type Policy = {
  version: number;
  targets: Array<{
    backendId: string;
    trusted: boolean;
    enabled: boolean;
    delegable: boolean;
    models: string[];
  }>;
  limits?: DelegateLimits;
  allowCrossBackendThreads?: boolean;
};

describe("OrchestrationPolicySettings", () => {
  let policy: Policy;

  afterEach(() => {
    setFeatureEnabled("ZoderMcp", false);
    cleanup();
  });

  beforeEach(() => {
    setFeatureEnabled("ZoderMcp", true);
    invoke.mockReset();
    policy = { version: 1, targets: [] };
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "backend_list") {
        return {
          version: 1,
          activeId: "codex",
          profiles: [
            {
              id: "bundled",
              name: "goose",
              transport: { kind: "bundled" },
              trustedHash: null,
              builtin: true,
              trusted: true,
            },
            {
              id: "codex",
              name: "Codex",
              transport: { kind: "stdio", command: "codex-acp", args: [], cwd: "", envNames: [] },
              trustedHash: "abc123",
            },
            {
              id: "pending",
              name: "Unconfirmed",
              transport: { kind: "stdio", command: "other", args: [], cwd: "", envNames: [] },
              trustedHash: null,
            },
          ],
        };
      }
      if (command === "orchestration_policy_get") return policy;
      if (command === "orchestration_policy_set") {
        policy = {
          version: 1,
          targets: (args?.targets as Policy["targets"]) ?? [],
          limits:
            (args?.limits as DelegateLimits | null | undefined) ??
            policy.limits,
          allowCrossBackendThreads:
            (args?.allowCrossBackendThreads as boolean | null | undefined) ??
            policy.allowCrossBackendThreads,
        };
        return policy;
      }
      throw new Error(`unexpected command ${command}`);
    });
  });

  it("defaults delegation off and persists explicit opt-in with models", async () => {
    render(<OrchestrationPolicySettings />);
    await waitFor(() => expect(screen.getByText("Codex")).toBeTruthy());

    const toggles = screen.getAllByLabelText("允许被委派") as HTMLInputElement[];
    expect(toggles.every((toggle) => !toggle.checked)).toBe(true);
    const unconfirmed = toggles.find((toggle) => toggle.disabled);
    expect(unconfirmed).toBeTruthy();

    // Rows are ordered bundled, Codex, Unconfirmed.
    fireEvent.click(toggles[1]);
    const modelInputs = screen.getAllByRole("textbox") as HTMLInputElement[];
    fireEvent.change(modelInputs[1], { target: { value: "gpt-5, gpt-5, " } });
    fireEvent.click(screen.getByRole("button", { name: "保存委派策略" }));

    await waitFor(() => expect(screen.getByText("已保存委派策略")).toBeTruthy());
    const saved = policy.targets.find((target) => target.backendId === "codex");
    expect(saved).toEqual({
      backendId: "codex",
      trusted: true,
      enabled: true,
      delegable: true,
      models: ["gpt-5"],
    });
    const pending = policy.targets.find((target) => target.backendId === "pending");
    expect(pending?.delegable).toBe(false);
  });

  it("hydrates existing delegable flags and models from persisted policy", async () => {
    policy = {
      version: 1,
      targets: [
        {
          backendId: "codex",
          trusted: true,
          enabled: true,
          delegable: true,
          models: ["gpt-5"],
        },
      ],
    };
    render(<OrchestrationPolicySettings />);
    await waitFor(() => expect(screen.getByDisplayValue("gpt-5")).toBeTruthy());
    const toggles = screen.getAllByLabelText("允许被委派") as HTMLInputElement[];
    expect(toggles[1].checked).toBe(true);
  });

  it("hydrates and persists configurable delegation limits", async () => {
    policy = {
      version: 1,
      targets: [],
      limits: { maxChildren: 3, maxDepth: 1, maxConcurrency: 2 },
    };
    render(<OrchestrationPolicySettings />);
    await waitFor(() =>
      expect(
        (screen.getByLabelText("最大子线程数") as HTMLInputElement).value,
      ).toBe("3"),
    );
    fireEvent.change(screen.getByLabelText("最大子线程数"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("最大委派深度"), {
      target: { value: "3" },
    });
    fireEvent.change(screen.getByLabelText("最大并发委派数"), {
      target: { value: "6" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存委派策略" }));
    await waitFor(() => expect(screen.getByText("已保存委派策略")).toBeTruthy());
    expect(policy.limits).toEqual({
      maxChildren: 5,
      maxDepth: 3,
      maxConcurrency: 6,
    });
    const crossToggle = screen.getByLabelText(
      "允许跨后端线程操作",
    ) as HTMLInputElement;
    expect(crossToggle.checked).toBe(false);
    fireEvent.click(crossToggle);
    fireEvent.click(screen.getByRole("button", { name: "保存委派策略" }));
    await waitFor(() => expect(policy.allowCrossBackendThreads).toBe(true));
  });

  it("shows save failures without clearing the form", async () => {
    render(<OrchestrationPolicySettings />);
    await waitFor(() => expect(screen.getByText("Codex")).toBeTruthy());
    invoke.mockImplementation(async (command: string) => {
      if (command === "orchestration_policy_set") throw new Error("disk full");
      throw new Error(`unexpected command ${command}`);
    });
    fireEvent.click(screen.getByRole("button", { name: "保存委派策略" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("disk full"),
    );
    expect(screen.getByText("Codex")).toBeTruthy();
  });
});
