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
let secretPresent = false;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: unknown) => {
    calls.push([command, args]);
    if (command === "mcp_registry_list") return { version: 1, entries: [] };
    return null;
  }),
}));

vi.mock("../../backendAdmin", () => ({
  listMcpRegistry: vi.fn(async () => registry),
  listMcpGrants: vi.fn(async () => grants),
  listBackends: vi.fn(async () => ({
    version: 1,
    activeId: "bundled",
    profiles: [
      {
        id: "bundled",
        name: "goose",
        transport: { kind: "bundled" },
        trustedHash: null,
        builtin: true,
        trusted: true,
      },
      { id: "claude", name: "Claude", transport: { kind: "bundled" } },
    ],
  })),
  saveMcpRegistryEntry: vi.fn(async (entry: unknown) => {
    calls.push(["save", entry]);
    return registry;
  }),
  deleteMcpRegistryEntry: vi.fn(async () => registry),
  diagnoseMcpRegistryEntry: vi.fn(async (hostId: string, serverId: string) => {
    calls.push(["diagnose", { hostId, serverId }]);
    registry.entries[0].status = "ok";
    return registry.entries[0];
  }),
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
  mcpSecretPresent: vi.fn(async (args: Record<string, unknown>) => {
    calls.push(["present", args]);
    return secretPresent;
  }),
  mcpSecretSet: vi.fn(async (args: Record<string, unknown>) => {
    calls.push(["secret-set", args]);
    secretPresent = true;
  }),
  mcpSecretClear: vi.fn(async (args: Record<string, unknown>) => {
    calls.push(["secret-clear", args]);
    secretPresent = false;
  }),
  scanMcpImports: vi.fn(async () => [
    {
      source: "claude",
      origin: "/home/.claude.json",
      serverId: "files",
      name: "NativeFiles",
      transport: "stdio",
      command: "npx",
      args: ["-y", "srv"],
      cwd: "",
      url: "",
      envNames: ["API_KEY"],
      headerNames: [],
      hasSecretValues: true,
      trusted: true,
    },
    {
      source: "mcp-json",
      origin: "C:\\repo\\.mcp.json",
      serverId: "repo",
      name: "RepoServer",
      transport: "stdio",
      command: "node",
      args: ["srv.js"],
      cwd: "",
      url: "",
      envNames: [],
      headerNames: [],
      hasSecretValues: false,
      trusted: false,
    },
  ]),
  applyMcpImports: vi.fn(async (args: Record<string, unknown>) => {
    calls.push(["import", args]);
    return { imported: 1, backups: ["/data/mcp-import-backups/1/.claude.json"] };
  }),
  mcpOauthStatus: vi.fn(async () => ({ signedIn: false, needsReauth: false })),
  mcpOauthBegin: vi.fn(async () => ({
    authUrl: "https://auth.example.test/authorize",
    redirectUri: "http://127.0.0.1:4000/callback",
    state: "state-1",
  })),
  mcpOauthCompleteLoopback: vi.fn(async () => ({ signedIn: true, needsReauth: false })),
  mcpOauthCompletePaste: vi.fn(async () => ({ signedIn: true, needsReauth: false })),
  mcpOauthSignOut: vi.fn(async () => {
    calls.push(["sign-out", null]);
  }),
}));

describe("McpRegistrySettings (P2 T027)", () => {
  beforeEach(() => {
    calls.length = 0;
    registry.entries[0].status = "needs-sign-in";
    grants = { version: 1, grants: [] };
    secretPresent = false;
    window.localStorage.clear();
  });
  afterEach(cleanup);

  it("lists registry entries with diagnostics and toggles backend grants", async () => {
    render(<McpRegistrySettings />);
    expect(await screen.findByText("Files")).toBeInTheDocument();
    expect(screen.getByText("需登录")).toBeInTheDocument();
    const claude = screen.getByLabelText("Claude");
    expect(claude).not.toBeChecked();
    fireEvent.click(claude);
    expect(screen.getByRole("dialog", { name: "确认授权" })).toBeInTheDocument();
    expect(
      screen.getByText("密钥值不会显示或写入配置；授权后凭据会在后端进程内存中解析并注入。"),
    ).toBeInTheDocument();
    expect(calls.some(([kind]) => kind === "grant")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确认授予" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "grant")).toBe(true));
    expect(calls.find(([kind]) => kind === "grant")?.[1]).toEqual({
      hostId: "local",
      backendId: "claude",
      serverId: "files",
    });
    // Grant loaded after refresh → checkbox checked; toggling again clears.
    await waitFor(() => expect(screen.getByLabelText("Claude")).toBeChecked());
    fireEvent.click(screen.getByLabelText("Claude"));
    fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "clear")).toBe(true));
  });

  it("shows the legacy-migration grant to goose as a normal revocable grant", async () => {
    grants = {
      version: 1,
      grants: [
        {
          grantId: "local.bundled.files",
          hostId: "local",
          backendId: "bundled",
          serverId: "files",
          trustedHash: "h",
          state: "on",
        },
      ],
    };
    render(<McpRegistrySettings />);
    await screen.findByText("Files");
    expect(
      screen.getByText(
        "旧版本地 MCP 配置迁移时会自动授予 goose（内置）；该授权与其他后端一样可在此查看并撤销。",
      ),
    ).toBeInTheDocument();
    const bundled = screen.getByLabelText("goose（内置）");
    expect(bundled).toBeChecked();
    fireEvent.click(bundled);
    expect(screen.getByRole("dialog", { name: "确认授权" })).toHaveTextContent(
      "将撤销 goose（内置） 对 Files 的授权。",
    );
    fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));
    await waitFor(() =>
      expect(calls.some(([kind]) => kind === "clear")).toBe(true),
    );
    expect(calls.find(([kind]) => kind === "clear")?.[1]).toEqual({
      hostId: "local",
      backendId: "bundled",
      serverId: "files",
    });
  });

  it("re-diagnoses an entry and refreshes its displayed status", async () => {
    render(<McpRegistrySettings />);
    await screen.findByText("Files");
    expect(screen.getByText("需登录")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "检查状态" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "diagnose",
        { hostId: "local", serverId: "files" },
      ]),
    );
    await waitFor(() => expect(screen.getByText("正常")).toBeInTheDocument());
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
    calls.length = 0;
    fireEvent.change(screen.getByLabelText("工作区路径"), {
      target: { value: "C:\\work" },
    });
    fireEvent.click(screen.getByRole("button", { name: "在此工作区启用" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "save")).toBe(true));
    const enabled = calls.find(([kind]) => kind === "save")?.[1] as {
      workspaceOverrides: unknown;
    };
    expect(enabled.workspaceOverrides).toEqual([
      { workspaceId: "C:\\work", enabled: true },
    ]);
  });

  it("adds a server from the form and edits it without sending secret values", async () => {
    render(<McpRegistrySettings />);
    await screen.findByText("Files");
    fireEvent.click(screen.getByRole("button", { name: "添加服务器" }));
    fireEvent.change(screen.getByLabelText("服务器 ID"), { target: { value: "docs" } });
    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "Docs" } });
    fireEvent.change(screen.getByLabelText("命令"), { target: { value: "npx" } });
    fireEvent.change(screen.getByLabelText("参数（每行一个）"), {
      target: { value: "-y\n@acme/docs" },
    });
    fireEvent.change(screen.getByLabelText("环境变量名称（逗号分隔）"), {
      target: { value: "TOKEN, REGION" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存服务器" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "save")).toBe(true));
    const saved = calls.find(([kind]) => kind === "save")?.[1] as Record<string, unknown>;
    expect(saved).toMatchObject({
      serverId: "docs",
      name: "Docs",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@acme/docs"],
      envNames: ["TOKEN", "REGION"],
      source: "manual",
    });
    expect(JSON.stringify(calls)).not.toContain("value");
  });

  it("stores and clears a secret value without reading it back", async () => {
    render(<McpRegistrySettings />);
    await screen.findByText("Files");
    const input = await screen.findByLabelText("设置 API_KEY 的值");
    fireEvent.change(input, { target: { value: "super-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存值" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "secret-set")).toBe(true));
    expect(calls.find(([kind]) => kind === "secret-set")?.[1]).toEqual({
      hostId: "local",
      serverId: "files",
      field: "env.API_KEY",
      value: "super-secret",
    });
    const clear = await screen.findByRole("button", { name: "清除值" });
    fireEvent.click(clear);
    await waitFor(() => expect(calls.some(([kind]) => kind === "secret-clear")).toBe(true));
  });

  it("offers the one-time legacy localStorage migration", async () => {
    const { saveMcpServers } = await import("../../mcp");
    saveMcpServers([
      {
        name: "Legacy",
        transport: "stdio",
        command: "node",
        args: ["server.js"],
        url: "",
        headers: {},
        env: { KEY: "secret-value" },
      },
    ]);
    render(<McpRegistrySettings />);
    fireEvent.click(await screen.findByRole("button", { name: "迁移旧 MCP 配置" }));
    await waitFor(() =>
      expect(calls.some(([command]) => command === "mcp_secret_set")).toBe(true),
    );
    expect(calls.find(([command]) => command === "mcp_secret_set")?.[1]).toMatchObject({
      hostId: "local",
      field: "env.KEY",
    });
    expect(
      await screen.findByText("已迁移 1 个旧 MCP 配置，跳过 0 个"),
    ).toBeInTheDocument();
  });

  it("scans native configs, disables untrusted entries and imports confirmed candidates", async () => {
    render(<McpRegistrySettings />);
    await screen.findByText("Files");
    fireEvent.click(screen.getByRole("button", { name: "扫描本机配置" }));
    expect(await screen.findByText("NativeFiles")).toBeInTheDocument();
    expect(screen.getByText("RepoServer")).toBeInTheDocument();
    expect(screen.getByText("工作区未受信任，不能导入")).toBeInTheDocument();
    expect(screen.getByLabelText("RepoServer")).toBeDisabled();
    expect(screen.getByText("包含私密值，仅导入名称，请导入后重新设置值")).toBeInTheDocument();
    // Per-item confirmation: nothing is selected until the user checks it.
    expect(screen.getByLabelText("NativeFiles")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "导入所选" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("NativeFiles"));
    fireEvent.click(screen.getByRole("button", { name: "导入所选" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "import")).toBe(true));
    const payload = calls.find(([kind]) => kind === "import")?.[1] as {
      candidates: Array<{ name: string }>;
      mode: string;
      confirm: boolean;
    };
    expect(payload.mode).toBe("copy");
    expect(payload.confirm).toBe(true);
    expect(payload.candidates.map((item) => item.name)).toEqual(["NativeFiles"]);
    expect(await screen.findAllByText("已导入 1 个 MCP 配置，备份 1 份")).not.toHaveLength(0);
  });

  it("switches hosts and keeps entries per host", async () => {
    registry.entries.push({
      serverId: "remote-server",
      hostId: "remote-box",
      name: "RemoteFiles",
      transport: "stdio",
      command: "npx",
      args: [],
      cwd: "",
      url: "",
      envNames: [],
      headerNames: [],
      workspaceOverrides: [],
      status: "ok",
      oauth: false,
      source: "manual",
    });
    try {
      render(<McpRegistrySettings />);
      await screen.findByText("Files");
      expect(screen.queryByText("RemoteFiles")).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Host"), { target: { value: "remote-box" } });
      expect(await screen.findByText("RemoteFiles")).toBeInTheDocument();
      expect(screen.queryByText("Files")).not.toBeInTheDocument();
    } finally {
      registry.entries.pop();
    }
  });

  it("completes OAuth sign-in and sign-out for an HTTP server", async () => {
    registry.entries[0] = {
      ...registry.entries[0],
      transport: "http",
      command: "",
      args: [],
      url: "https://mcp.example.test/mcp",
      envNames: [],
      headerNames: ["Authorization"],
      oauth: true,
    } as unknown as (typeof registry.entries)[number];
    const original = { ...registry.entries[0] };
    try {
      render(<McpRegistrySettings />);
      await screen.findByText("Files");
      expect(await screen.findByText(/未登录/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "OAuth 登录" }));
      expect(await screen.findByText("OAuth 登录完成")).toBeInTheDocument();
      expect(await screen.findByText(/已登录/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
      await waitFor(() => expect(calls.some(([kind]) => kind === "sign-out")).toBe(true));
      expect(await screen.findByText("已退出 OAuth 登录")).toBeInTheDocument();
    } finally {
      registry.entries[0] = {
        ...original,
        transport: "stdio",
        url: "",
        envNames: ["API_KEY"],
        headerNames: [],
        oauth: false,
        command: "npx",
        args: ["-y", "srv"],
      } as unknown as (typeof registry.entries)[number];
    }
  });

  it("supports an explicit move import mode with backup warning", async () => {
    render(<McpRegistrySettings />);
    await screen.findByText("Files");
    fireEvent.click(screen.getByRole("button", { name: "扫描本机配置" }));
    await screen.findByText("NativeFiles");
    fireEvent.click(screen.getByLabelText("NativeFiles"));
    fireEvent.change(screen.getByLabelText("导入方式"), {
      target: { value: "move" },
    });
    expect(
      screen.getByText("移动前会备份原配置文件；只删除你勾选的条目。"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "导入所选" }));
    await waitFor(() => expect(calls.some(([kind]) => kind === "import")).toBe(true));
    const payload = calls.find(([kind]) => kind === "import")?.[1] as {
      mode: string;
      candidates: Array<{ name: string }>;
    };
    expect(payload.mode).toBe("move");
    expect(payload.candidates.map((item) => item.name)).toEqual(["NativeFiles"]);
  });
});
