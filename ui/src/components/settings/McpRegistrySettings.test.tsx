import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpRegistrySettings } from "./McpRegistrySettings";

const calls: Array<[string, unknown]> = [];
const registry = {
  version: 1,
  entries: [
    {
      serverId: "files",
      hostId: "local",
      name: "Files",
      transport: "stdio",
      command: "npx",
      args: ["-y", "srv"],
      cwd: "",
      url: "",
      envNames: ["API_KEY"],
      headerNames: [],
      workspaceOverrides: [],
      status: "needs-sign-in",
      oauth: false,
      source: "manual",
    },
  ],
};
let grants = { version: 1, grants: [] as Array<Record<string, unknown>> };

vi.mock("../../backendAdmin", () => ({
  listMcpRegistry: vi.fn(async () => registry),
  listMcpGrants: vi.fn(async () => grants),
  listBackends: vi.fn(async () => ({
    version: 1,
    activeId: "bundled",
    profiles: [
      { id: "claude", name: "Claude", transport: { kind: "bundled" } },
    ],
  })),
  saveMcpRegistryEntry: vi.fn(async (entry: unknown) => {
    calls.push(["save", entry]);
    return registry;
  }),
  deleteMcpRegistryEntry: vi.fn(async () => registry),
  setMcpGrant: vi.fn(async (args: Record<string, unknown>) => {
    calls.push(["grant", args]);
    grants = {
      version: 1,
      grants: [
        {
          grantId: "local.claude.files",
          hostId: "local",
          backendId: "claude",
          serverId: "files",
          trustedHash: "h",
          state: "on",
        },
      ],
    };
    return grants;
  }),
  clearMcpGrant: vi.fn(async (args: Record<string, unknown>) => {
    calls.push(["clear", args]);
    grants = { version: 1, grants: [] };
    return grants;
  }),
}));

describe("McpRegistrySettings (P2 T027)", () => {
  beforeEach(() => {
    calls.length = 0;
    grants = { version: 1, grants: [] };
  });
  afterEach(cleanup);

  it("lists registry entries with diagnostics and toggles backend grants", async () => {
    render(<McpRegistrySettings />);
    expect(await screen.findByText("Files")).toBeInTheDocument();
    expect(screen.getByText("需登录")).toBeInTheDocument();
    const claude = screen.getByLabelText("Claude");
    expect(claude).not.toBeChecked();
    fireEvent.click(claude);
    await waitFor(() => expect(calls.some(([kind]) => kind === "grant")).toBe(true));
    expect(calls.find(([kind]) => kind === "grant")?.[1]).toEqual({
      hostId: "local",
      backendId: "claude",
      serverId: "files",
    });
    // Grant loaded after refresh → checkbox checked; toggling again clears.
    await waitFor(() => expect(screen.getByLabelText("Claude")).toBeChecked());
    fireEvent.click(screen.getByLabelText("Claude"));
    await waitFor(() => expect(calls.some(([kind]) => kind === "clear")).toBe(true));
  });

  it("adds a sparse workspace override (disabled in that workspace)", async () => {
    render(<McpRegistrySettings />);
    await screen.findByText("Files");
    fireEvent.change(screen.getByLabelText("工作区路径"), {
      target: { value: "C:\\work" },
    });
    fireEvent.click(screen.getByRole("button", { name: "在此工作区停用" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "save")).toBe(true));
    const saved = calls.find(([kind]) => kind === "save")?.[1] as {
      workspaceOverrides: unknown;
    };
    expect(saved.workspaceOverrides).toEqual([
      { workspaceId: "C:\\work", enabled: false },
    ]);
  });
});
