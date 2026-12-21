import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent,  screen, waitFor } from "@testing-library/react";

import { setFeatureEnabled } from "../../features";
import { setLanguage } from "../../i18n";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

// The real store on purpose (T017c review F1). Mocking `useAppStore` is what let
// the connecting cases assign `remoteState`/`remoteProfileId` by hand — a shortcut
// that proved the cancel button exists while saying nothing about it being
// reachable, because on a desktop the panel learns the dialling profile only from
// the `remote://changed` payload, through `applyRemoteStatus`.
import { useAppStore } from "../../state/store";
import { RemoteWorkspaceSettings } from "./RemoteWorkspaceSettings";
import type { BackendProfile, BackendTransport } from "../../backendProfiles";
import type { RemoteStatusView } from "../../remoteStatus";

import { renderWithShortcuts as render } from "../../test-utils";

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
    // A dial that is still in flight, which is the only state a cancel entry can
    // legitimately appear in. Resolving it would let `connectRemote` settle the
    // store to `connected` and the panel would have nothing to render.
    if (command === "remote_connect") return new Promise(() => {});
    return Promise.resolve(null);
  });
}

function calls(command: string): unknown[][] {
  return invokeMock.mock.calls.filter(([name]) => name === command);
}

/**
 * Feeds the store a `remote://changed` view the way `App.tsx` does for a real
 * event, so the panel's knowledge of the dial comes from the payload rather than
 * from the test.
 */
function emitRemote(view: RemoteStatusView): void {
  useAppStore.getState().applyRemoteStatus(view);
}

/** Starts a real dial and lets the backend's own `connecting` event name the row. */
function startDial(profileId: string, dialledId: string | null): void {
  void useAppStore.getState().connectRemote(profileId);
  emitRemote({ state: "connecting", profileId: dialledId });
}

function resetStore(): void {
  useAppStore.setState({
    remoteState: "idle",
    remoteProfileId: null,
    remoteError: null,
    workspaceScope: "local",
    workspace: "",
  });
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

  // R4c: the remote workspace panel is the remote surface, so its copy has to
  // parse in English too. The EN entries are load-bearing: without them the
  // empty state and the create entry keep their Chinese labels and the lookups
  // below fail.
  it("renders the English copy when the language is English", async () => {
    serveProfiles([]);
    setLanguage("en");
    try {
      render(<RemoteWorkspaceSettings />);

      expect(
        await screen.findByText("No SSH remote workspace profiles yet."),
      ).toBeInTheDocument();
      expect(
        (
          await screen.findAllByRole("button", { name: "New SSH profile" })
        ).length,
      ).toBeGreaterThan(0);
    } finally {
      setLanguage("zh");
    }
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
    serveProfiles([DEV_BOX, OTHER_BOX]);
    // Driven through `connectRemote` plus the backend's `connecting` event rather
    // than by assigning store fields: the row only swaps its own label when the
    // *event* names it, and that is the path a user is actually on.
    startDial("dev", "dev");
    render(<RemoteWorkspaceSettings />);

    const connect = await screen.findByLabelText("连接 Dev box");
    expect(connect).toBeDisabled();
    expect(connect).toHaveTextContent("正在连接…");
    // A connecting state for some other profile must still disable it but stay plain.
    const other = await screen.findByLabelText("连接 Other box");
    expect(other).toBeDisabled();
    expect(other).toHaveTextContent(/^连接$/);
  });

  it("keeps the label plain when the connecting event names no profile", async () => {
    // The same dial, seen through the payload `remote_connect` used to emit before
    // T017c's fix round recorded the profile (review F1). Nothing in the panel may
    // guess here: guessing is what made the dead `正在连接…` copy look worked around.
    serveProfiles([DEV_BOX, OTHER_BOX]);
    startDial("dev", null);
    render(<RemoteWorkspaceSettings />);

    const connect = await screen.findByLabelText("连接 Dev box");
    expect(connect).toBeDisabled();
    expect(connect).toHaveTextContent(/^连接$/);
  });

  it("offers a per-row disconnect only for the connected profile", async () => {
    serveProfiles([DEV_BOX, OTHER_BOX]);
    emitRemote({ state: "connected", profileId: "dev" });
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

  it("hands the profile id to the backend when connecting", async () => {
    serveProfiles([DEV_BOX]);
    render(<RemoteWorkspaceSettings />);

    fireEvent.click(await screen.findByLabelText("连接 Dev box"));
    await waitFor(() => expect(calls("remote_connect")).toHaveLength(1));
    expect(calls("remote_connect")[0]).toEqual([
      "remote_connect",
      { profileId: "dev" },
    ]);
    // The store followed the command, not the other way round: the panel never
    // writes the connection state itself.
    expect(useAppStore.getState().remoteState).toBe("connecting");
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
      emitRemote({
        state: "error",
        profileId: "dev",
        errorType: type,
        errorDetails: details,
      });
      render(<RemoteWorkspaceSettings />);
      const line = await screen.findByText(copy);
      expect(line).toBeInTheDocument();
      seen.set(type, line.textContent ?? "");
    }

    const texts = [...seen.values()];
    expect(texts).toHaveLength(7);
    expect(new Set(texts).size).toBe(7);
  });

  it("keeps key material out of the probe's rendered and copied diagnostics", async () => {
    // NFR-005. `identityFile` is the one field on an SSH profile that names a
    // credential, and a failed probe is exactly when the user reads *and* copies
    // the detail block. Both exits go through `redactErrorDetails`, so this pins
    // them together: the screen and the clipboard, driven with real key-material
    // shapes rather than a neutral string — a neutral string stays green even with
    // the filter removed, which is the false green this branch already recorded.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    serveProfiles([DEV_BOX]);
    const list = invokeMock.getMockImplementation();
    invokeMock.mockImplementation((command: string) => {
      if (command === "remote_test") {
        return Promise.resolve({
          ok: false,
          problems: [
            'Load key "~/.ssh/id_ed25519": bad permissions',
            "could not read C:\\Users\\ops\\.ssh\\id_rsa",
            "-----BEGIN OPENSSH PRIVATE KEY-----",
            "port 2222 refused the connection",
          ],
          reason: "identity file ~/.ssh/id_ed25519 was refused by the remote host",
          elapsedMs: 42,
        });
      }
      return list?.(command) ?? Promise.resolve(null);
    });
    render(<RemoteWorkspaceSettings />);

    fireEvent.click(await screen.findByLabelText("测试 Dev box 的连接"));

    expect(await screen.findByText("错误详情")).toBeInTheDocument();
    const rendered = document.body.textContent ?? "";
    // (a) No fragment of the key material survives — neither the path nor its
    // basename, on either exit.
    expect(rendered).not.toContain("id_ed25519");
    expect(rendered).not.toContain("id_rsa");
    expect(rendered).not.toContain(".ssh");
    expect(rendered).not.toContain("OPENSSH PRIVATE KEY");
    // (b) The benign diagnostic still reaches the screen verbatim: the fallback
    // must not swallow the part of the message a user can act on.
    expect(rendered).toContain("port 2222 refused the connection");

    fireEvent.click(screen.getByRole("button", { name: "复制错误详情" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).not.toContain("id_ed25519");
    expect(copied).not.toContain("id_rsa");
    expect(copied).not.toContain(".ssh");
    expect(copied).not.toContain("OPENSSH PRIVATE KEY");
    expect(copied).toContain("port 2222 refused the connection");
  });

  it("copies a fallback sentence when the whole detail block was redacted", async () => {
    // The copy button used to return silently when every line had to be
    // dropped: the user clicked "复制错误详情" and nothing happened at all — no
    // clipboard text and no "已复制" hint. The clipboard now carries the same
    // fallback sentence this panel renders when the whole block is redacted
    // (an existing key; no new locale entry).
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    serveProfiles([DEV_BOX]);
    const list = invokeMock.getMockImplementation();
    invokeMock.mockImplementation((command: string) => {
      if (command === "remote_test") {
        return Promise.resolve({
          ok: false,
          problems: ["Identity file ~/.ssh/id_ed25519 not accessible"],
          reason: "identity file ~/.ssh/id_ed25519 was refused by the remote host",
          elapsedMs: 42,
        });
      }
      return list?.(command) ?? Promise.resolve(null);
    });
    render(<RemoteWorkspaceSettings />);

    fireEvent.click(await screen.findByLabelText("测试 Dev box 的连接"));
    expect(await screen.findByText("错误详情")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制错误详情" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("详细信息已隐去"),
    );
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

  it("reaches the shared cancel command from the dialled row only", async () => {
    // AC-002: the 取消 entry has to exist on a dial the user is actually watching —
    // which means it has to survive the real event chain, not just a hand-written
    // store — and it has to reach the backend through the store rather than an IPC
    // call of the panel's own. Scoped to the dialled profile because a second row's
    // cancel would raise the one shared slot for a dial the user is not looking at.
    serveProfiles([DEV_BOX, OTHER_BOX]);
    startDial("dev", "dev");
    render(<RemoteWorkspaceSettings />);

    const cancel = await screen.findByLabelText("取消连接 Dev box");
    fireEvent.click(cancel);
    await waitFor(() => expect(calls("backend_test_cancel")).toHaveLength(1));
    expect(calls("backend_test_cancel")[0]?.[1]).toEqual({ scope: "remote" });
    expect(screen.queryByLabelText("取消连接 Other box")).toBeNull();
    // No optimistic rewrite: Rust owns the connection state.
    expect(useAppStore.getState().remoteState).toBe("connecting");
  });

  it("offers no cancel entry when the connecting event names no profile", async () => {
    // The counter-proof for the same entry (review F1), driven through the store. What it
    // actually blocks is the panel knowing the dialling row from somewhere other than the
    // event: `applyRemoteStatus` keeping the previous id when the payload says null (the
    // row would still read "dev"), a store field authored by `connectRemote` and OR-ed
    // into the row predicate (`startDial` calls that real action, so it gets written), or
    // a predicate that drops the id comparison and offers the entry on every connecting
    // row. Each of those paints an entry for a row this payload did not name, and the
    // cancel reaches the one shared Rust slot — so it would stop a run the user is not
    // looking at. Trusting the optimistic id does *not* slip through: `startDial` emits
    // over the top of it, which is the whole point. What this case cannot see is a copy
    // kept inside the component, because it calls the store rather than clicking the
    // button; the case below closes that gap.
    serveProfiles([DEV_BOX, OTHER_BOX]);
    startDial("dev", null);
    render(<RemoteWorkspaceSettings />);
    await screen.findByText("Dev box");
    await screen.findByText("Other box");

    expect(screen.queryByLabelText(/取消连接/)).toBeNull();
    expect(useAppStore.getState().remoteState).toBe("connecting");
  });

  it("takes the cancel entry back when the event retracts the dialled profile", async () => {
    // The same retraction, reached the way a user reaches it: the 连接 button's own
    // `onClick`. Round 1's counter-proof above starts the dial through the store, so a fix
    // that remembered the clicked row in component-local state and OR-ed it into the
    // predicate stayed green in both — local state never set without a click, and once
    // set the retracted event could not clear it. That copy is the second author F1
    // rejected: it survives the event that says no row is dialling, and it names a row for
    // dials started by any other route.
    //
    // The first two assertions exist to stop the last one from being vacuous: the
    // optimistic write does paint the entry, and the rows are on screen, so an entry is
    // reachable in this render. Once the backend's own `connecting` event arrives naming no
    // profile the event must win — no entry on any row, and no invented state either
    // (AC-002: the panel does not own the connection).
    serveProfiles([DEV_BOX, OTHER_BOX]);
    render(<RemoteWorkspaceSettings />);
    const connect = await screen.findByLabelText("连接 Dev box");

    fireEvent.click(connect);
    expect(screen.getByLabelText("取消连接 Dev box")).toBeInTheDocument();

    act(() => emitRemote({ state: "connecting", profileId: null }));
    await screen.findByText("Dev box");
    expect(screen.queryByLabelText(/取消连接/)).toBeNull();
    expect(await screen.findByLabelText("连接 Dev box")).toBeDisabled();
    expect(useAppStore.getState().remoteState).toBe("connecting");
  });

  it("localizes backend validation messages in English", async () => {
    serveProfiles([DEV_BOX]);
    const list = invokeMock.getMockImplementation();
    invokeMock.mockImplementation((command: string) => {
      if (command === "remote_test") {
        return Promise.resolve({
          ok: false,
          problems: [
            "SSH 后端的用户名不能以 - 开头",
            "SSH 后端的私钥路径不存在，或不是普通文件",
          ],
          reason: "SSH 后端的远程工作目录必须是 POSIX 绝对路径",
          elapsedMs: 8,
        });
      }
      return list?.(command) ?? Promise.resolve(null);
    });
    setLanguage("en");
    try {
      render(<RemoteWorkspaceSettings />);

      fireEvent.click(
        await screen.findByLabelText("Test the Dev box connection"),
      );

      expect(
        await screen.findByText(
          "The SSH backend field (Username) must not start with -",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "The SSH identity file does not exist or is not a regular file",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "Reason: The SSH remote workspace must be an absolute POSIX path",
        ),
      ).toBeInTheDocument();
    } finally {
      setLanguage("zh");
    }
  });

  it("localizes a rejected SSH save in the form", async () => {
    serveProfiles([]);
    const list = invokeMock.getMockImplementation();
    invokeMock.mockImplementation((command: string, payload?: unknown) => {
      if (command === "backend_save") {
        return Promise.reject(new Error("后端名称不能为空"));
      }
      return list?.(command, payload) ?? Promise.resolve(null);
    });
    setLanguage("en");
    try {
      render(<RemoteWorkspaceSettings />);
      const [create] = await screen.findAllByRole("button", {
        name: "New SSH profile",
      });
      fireEvent.click(create);

      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Box" },
      });
      fireEvent.change(screen.getByLabelText("Host"), {
        target: { value: "host.example.com" },
      });
      fireEvent.change(screen.getByLabelText("Username"), {
        target: { value: "zoder" },
      });
      fireEvent.change(screen.getByLabelText("Port"), {
        target: { value: "22" },
      });
      fireEvent.change(screen.getByLabelText("Remote start command"), {
        target: { value: "goose acp" },
      });
      fireEvent.change(screen.getByLabelText("Remote workspace directory"), {
        target: { value: "/srv/app" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Backend name is required");
      expect(/\p{Script=Han}/u.test(alert.textContent ?? "")).toBe(false);
    } finally {
      setLanguage("zh");
    }
  });

  it("moves focus into the SSH form and returns it to the opener on Escape", async () => {
    serveProfiles([]);
    render(<RemoteWorkspaceSettings />);
    const [create] = await screen.findAllByRole("button", {
      name: "新建 SSH 配置",
    });
    create.focus();
    expect(create).toHaveFocus();

    fireEvent.click(create);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveFocus();

    expect(fireEvent.keyDown(dialog, { key: "Escape" })).toBe(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(create).toHaveFocus();
  });

  it("restores focus to the opener after the remote trust dialog closes", async () => {
    serveProfiles([]);
    const list = invokeMock.getMockImplementation();
    const savedView = {
      version: 1,
      activeId: "bundled",
      profiles: [{ ...DEV_BOX, id: "box", name: "Box" }],
    };
    invokeMock.mockImplementation((command: string, payload?: unknown) => {
      if (command === "backend_save") return Promise.resolve(savedView);
      if (command === "backend_test") {
        return Promise.resolve({
          ok: true,
          problems: [],
          resolved: null,
          hash: "abc",
          confirmed: false,
        });
      }
      return list?.(command, payload) ?? Promise.resolve(null);
    });
    render(<RemoteWorkspaceSettings />);
    const [create] = await screen.findAllByRole("button", {
      name: "新建 SSH 配置",
    });
    create.focus();
    fireEvent.click(create);
    await screen.findByRole("dialog");

    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "Box" },
    });
    fireEvent.change(screen.getByLabelText("主机"), {
      target: { value: "host.example.com" },
    });
    fireEvent.change(screen.getByLabelText("用户名"), {
      target: { value: "zoder" },
    });
    fireEvent.change(screen.getByLabelText("端口"), {
      target: { value: "22" },
    });
    fireEvent.change(screen.getByLabelText("远程启动命令"), {
      target: { value: "goose acp" },
    });
    fireEvent.change(screen.getByLabelText("远程工作目录"), {
      target: { value: "/srv/app" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    const trustDialog = await screen.findByRole("dialog", {
      name: "确认外部后端“Box”",
    });
    expect(trustDialog).toHaveAttribute("aria-modal", "true");
    expect(trustDialog).toHaveFocus();

    fireEvent.keyDown(trustDialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(create).toHaveFocus();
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
    emitRemote({ state: "connected", profileId: "dev" });
    render(<RemoteWorkspaceSettings />);
    await screen.findByText("Dev box");
    expect(screen.queryByLabelText(/取消连接/)).toBeNull();
  });
});
