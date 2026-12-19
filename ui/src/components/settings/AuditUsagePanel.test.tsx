import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuditStats } from "../../backendAdmin";
import { useAppStore } from "../../state/store";
import { mergeBackendUsage } from "../../usage";
import { AuditUsagePanel } from "./AuditUsagePanel";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../backendAdmin", () => ({
  getAuditStats: vi.fn(async () => [
    {
      backendId: "bundled",
      total: 2,
      methods: [{ method: "session/prompt", count: 2, lastAt: 100 }],
    },
  ]),
}));

afterEach(() => {
  cleanup();
  useAppStore.setState({ usageByBackend: {} });
  vi.clearAllMocks();
});

describe("AuditUsagePanel (P4 T048)", () => {
  it("aggregates usage per backend and shows unavailable when data is missing", async () => {
    useAppStore.setState({
      usageByBackend: {
        bundled: mergeBackendUsage(undefined, {
          totalTokens: 100,
          cost: 0.01,
          costSource: "provider_reported",
        }),
      },
    });
    render(
      <AuditUsagePanel
        backends={[
          { id: "bundled", name: "内置 goose" },
          { id: "codex", name: "Codex" },
        ]}
      />,
    );
    expect(screen.getByText("内置 goose")).toBeTruthy();
    expect(screen.getByText(/tokens 100/)).toBeTruthy();
    expect(screen.getByText("无用量数据")).toBeTruthy();
    expect(await screen.findByText("session/prompt")).toBeTruthy();
    expect(screen.getByText("Codex")).toBeTruthy();
    const serialized = document.body.textContent ?? "";
    expect(serialized).not.toContain("params");
    expect(serialized).not.toContain("secret");
    expect(getAuditStats).toHaveBeenCalled();
  });
});
