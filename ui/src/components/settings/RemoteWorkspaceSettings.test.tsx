import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { setFeatureEnabled } from "../../features";

const { invokeMock, storeState } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  storeState: {
    status: "ready" as string,
    remoteState: "idle" as string,
    remoteProfileId: null as string | null,
    remoteError: null as unknown,
    workspaceScope: "local" as string,
    workspace: "" as string,
    connectRemote: vi.fn(),
    disconnectRemote: vi.fn(),
    cancelRemoteConnect: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

import { RemoteWorkspaceSettings } from "./RemoteWorkspaceSettings";
import type { BackendProfile, BackendTransport } from "../../backendProfiles";

type Ssh = Extract<BackendTransport, { kind: "ssh" }>;

const SSH_TRANSPORT: Ssh = {
  kind: "ssh",
  host: "dev.example.com",
  user: "zoder",
  port: 2222,
  identityFile: "C:\\keys\\id_ed25519",
  remoteCommand: "goose acp",
  remoteWorkspace: "/srv/project",
  connectTimeoutMs: 5000,
};

const DEV_BOX: BackendProfile = {
  id: "dev",
  name: "Dev box",
  trustedHash: null,
  transport: SSH_TRANSPORT,
};

/** A second host, so "only the connected one" is a claim something can falsify. */
const OTHER_BOX: BackendProfile = {
  ...DEV_BOX,
  id: "staging",
  name: "Other box",
  transport: { ...SSH_TRANSPORT, host: "staging.example.com" },
};

/** A bundled-only list plus whatever SSH profiles the case needs. */
function serveProfiles(profiles: BackendProfile[]): void {
  invokeMock.mockImplementation((command: string) => {
    if (command === "backend_list") {
      return Promise.resolve({
        activeId: "bundled",
        profiles: [
          {
            id: "claude-code",
            name: "Claude Code",
            transport: {
              kind: "stdio",
              command: "claude",
              args: [],
              cwd: "D:\\work",
              envNames: [],
            },
          },
          ...profiles,
        ],
        warning: "",
      });
    }
    return Promise.resolve(null);
  });
}

function resetStore(): void {
  storeState.remoteState = "idle";
  storeState.remoteProfileId = null;
  storeState.remoteError = null;
  storeState.workspaceScope = "local";
  storeState.workspace = "";
  storeState.connectRemote.mockReset();
  storeState.disconnectRemote.mockReset();
  storeState.cancelRemoteConnect.mockReset();
}

describe("RemoteWorkspaceSettings", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    resetStore();
    setFeatureEnabled("RemoteWorkspace", true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    resetStore();
    setFeatureEnabled("RemoteWorkspace", false);
  });

  it("renders nothing and issues no invoke while the flag is off", () => {
    // AC-009 / FR-009: a disabled flag must not reach the SSH surface at all, so
    // the guard is "zero calls", not merely "nothing painted".
    setFeatureEnabled("RemoteWorkspace", false);
    serveProfiles([DEV_BOX]);
    const { container } = render(<RemoteWorkspaceSettings />);
    expect(container.innerHTML).toBe("");
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("lists saved SSH profiles with their target and actions", async () => {
    serveProfiles([DEV_BOX]);
    render(<RemoteWorkspaceSettings />);

    expect(await screen.findByText("Dev box")).toBeInTheDocument();
    // `describeBackendTarget` splits the target across more than one element, so
    // the assertion is presence rather than a single unique match.
    expect(
      (await screen.findAllByText(/dev\.example\.com:2222/)).length,
    ).toBeGreaterThan(0);
    expect(screen.getByLabelText("连接 Dev box")).toBeInTheDocument();
    expect(screen.getByLabelText("测试 Dev box 的连接")).toBeInTheDocument();
  });

  it("hides non-SSH profiles", async () => {
    serveProfiles([DEV_BOX]);
    render(<RemoteWorkspaceSettings />);
    await screen.findByText("Dev box");
    expect(screen.queryByText("Claude Code")).toBeNull();
  });

  it("shows the empty state with a create entry when no SSH profile exists", async () => {
    serveProfiles([]);
    render(<RemoteWorkspaceSettings />);

    expect(
      await screen.findByText("还没有 SSH 远程工作区配置。"),
    ).toBeInTheDocument();
    // The header and the empty state both offer creation, so either is enough.
    expect(
      (await screen.findAllByRole("button", { name: "新建 SSH 配置" })).length,
    ).toBeGreaterThan(0);
  });

  it("opens the SSH form with the FR-001 fields and no password input", async () => {
    // FR-001 / NFR-001 / AC-001: authentication is key or agent only. A password
    // field would be a compliance failure, so it is asserted structurally.
    serveProfiles([]);
    render(<RemoteWorkspaceSettings />);
    const [create] = await screen.findAllByRole("button", {
      name: "新建 SSH 配置",
    });
    fireEvent.click(create);

    // Fields that carry a hint fold that hint into the label's accessible name,
    // so each is matched by its stem rather than the whole string.
    expect(screen.getByLabelText(/主机/)).toBeInTheDocument();
    expect(screen.getByLabelText(/用户名/)).toBeInTheDocument();
    expect(screen.getByLabelText(/端口/)).toBeInTheDocument();
    expect(screen.getByLabelText(/私钥文件路径/)).toBeInTheDocument();
    expect(screen.getByLabelText(/远程启动命令/)).toBeInTheDocument();
    expect(screen.getByLabelText(/远程工作目录/)).toBeInTheDocument();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it("disables connecting and says so while a dial is in flight", async () => {
    serveProfiles([DEV_BOX]);
    storeState.remoteState = "connecting";
    // The row only swaps its own label when it is the profile being dialled, so a
    // connecting state for some other profile must still disable it but stay plain.
    storeState.remoteProfileId = "dev";
    render(<RemoteWorkspaceSettings />);

    const connect = await screen.findByLabelText("连接 Dev box");
    expect(connect).toBeDisabled();
    expect(connect).toHaveTextContent("正在连接…");
  });

  it("offers a per-row disconnect only for the connected profile", async () => {
    serveProfiles([DEV_BOX, OTHER_BOX]);
    storeState.remoteState = "connected";
    storeState.remoteProfileId = "dev";
    render(<RemoteWorkspaceSettings />);
    // Wait for the list to resolve: the header paints a disconnect control on the
    // connected state alone, so querying before the rows exist measures the header
    // and passes for the wrong reason.
    await screen.findByText("Dev box");
    await screen.findByText("Other box");

    const rows = (await screen.findAllByText("断开")).filter(
      (node) => node.closest("li") !== null,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.closest("li")?.textContent).toContain("Dev box");
    // The header carries its own way out, independent of which profile is dialled.
    expect(
      (await screen.findAllByText("断开")).length,
    ).toBeGreaterThan(rows.length);
  });

  it("hands the profile id to the store when connecting", async () => {
    serveProfiles([DEV_BOX]);
    render(<RemoteWorkspaceSettings />);

    fireEvent.click(await screen.findByLabelText("连接 Dev box"));
    await waitFor(() =>
      expect(storeState.connectRemote).toHaveBeenCalledWith("dev"),
    );
  });

  it("renders seven distinct messages for the seven SSH error tags", async () => {
    // AC-008: "分别显示不同提示" — the copy must differ pairwise, not just exist.
    // `unknown` is the sanitized stderr when there is any, and the generic line
    // only when there is not, so that case is exercised without details.
    serveProfiles([DEV_BOX]);
    const cases: Array<[string, string, string | null]> = [
      [
        "auth_failed",
        "SSH 认证失败：请检查私钥是否由 ssh-agent 提供、公钥是否已授权；若私钥文件权限过于宽松，请收紧为仅当前用户可读。",
        null,
      ],
      ["timeout", "连接超时，请检查网络和目标主机是否可达。", null],
      ["unreachable", "主机不可达，请检查网络连接。", null],
      [
        "missing_ssh",
        "本机没有 OpenSSH（ssh.exe）。请在 Windows「设置 → 应用 → 可选功能」中安装「OpenSSH 客户端」，或用 where.exe ssh 自查后重试。",
        null,
      ],
      [
        "host_key_unknown",
        "该主机的密钥未被信任，或与已有记录不一致。Zoder 不会替你接受主机密钥：请在系统终端用 ssh 连接一次，核对指纹后再试。",
        null,
      ],
      [
        "remote_command_missing",
        "远程主机上找不到要启动的命令（例如 goose）。请在该主机上确认它已安装并在 PATH 中；这与本机是否装有 OpenSSH 无关。",
        null,
      ],
      ["unknown", "发生了未知错误。", null],
    ];
    const seen = new Map<string, string>();

    for (const [type, copy, details] of cases) {
      cleanup();
      resetStore();
      storeState.remoteState = "error";
      storeState.remoteProfileId = "dev";
      storeState.remoteError = { type, details, reason: null };
      render(<RemoteWorkspaceSettings />);
      const line = await screen.findByText(copy);
      expect(line).toBeInTheDocument();
      seen.set(type, line.textContent ?? "");
    }

    const texts = [...seen.values()];
    expect(texts).toHaveLength(7);
    expect(new Set(texts).size).toBe(7);
  });

  it("refuses a dial while a probe is in flight on any row", async () => {
    // The dial and the probe share one cancel handle on the Rust side, so the
    // panel must not have both in flight — otherwise the cancel answers only
    // whichever started last. Guarded across rows, because `tests` is keyed
    // per profile and the probe button only disables its own row.
    serveProfiles([DEV_BOX, OTHER_BOX]);
    const list = invokeMock.getMockImplementation();
    invokeMock.mockImplementation((command: string) => {
      if (command === "remote_test") return new Promise(() => {});
      return list?.(command) ?? Promise.resolve(null);
    });
    render(<RemoteWorkspaceSettings />);

    fireEvent.click(await screen.findByLabelText("测试 Other box 的连接"));
    // Wait for the state that proves the probe is actually in flight: the
    // assertion that follows passes trivially on the pre-click render.
    await screen.findByText("测试中…");
    expect(await screen.findByLabelText("连接 Dev box")).toBeDisabled();
  });

  it("hands the cancel to the store once, on the dialled row only", async () => {
    // AC-002: the 取消 entry has to exist while a dial is in flight, and it has to
    // reach the store action rather than an IPC call of its own. Scoped to the
    // dialled profile because a second row's cancel would raise the one shared
    // slot for a dial the user is not looking at.
    serveProfiles([DEV_BOX, OTHER_BOX]);
    storeState.remoteState = "connecting";
    storeState.remoteProfileId = "dev";
    render(<RemoteWorkspaceSettings />);

    const cancel = await screen.findByLabelText("取消连接 Dev box");
    fireEvent.click(cancel);
    await waitFor(() =>
      expect(storeState.cancelRemoteConnect).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByLabelText("取消连接 Other box")).toBeNull();
  });

  it("offers no cancel entry while idle or connected", async () => {
    // The entry is a dial-state control. Rendered while idle it would offer to
    // cancel nothing — and the Rust slot is single-shot, so it would instead
    // spend a cancel a later probe was waiting for.
    serveProfiles([DEV_BOX]);
    render(<RemoteWorkspaceSettings />);
    await screen.findByLabelText("连接 Dev box");
    expect(screen.queryByLabelText(/取消连接/)).toBeNull();

    cleanup();
    resetStore();
    storeState.remoteState = "connected";
    storeState.remoteProfileId = "dev";
    render(<RemoteWorkspaceSettings />);
    await screen.findByText("Dev box");
    expect(screen.queryByLabelText(/取消连接/)).toBeNull();
  });
});
