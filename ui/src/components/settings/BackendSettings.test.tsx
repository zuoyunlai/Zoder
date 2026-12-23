import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const { invokeMock, storeState } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  storeState: { status: "ready" as string },
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

import { BackendSettings, BackendTrustDialog } from "./BackendSettings";
import { setLanguage } from "../../i18n";
import { ShortcutProvider, useShortcutScope } from "../../shortcuts/ShortcutProvider";
import type { ShortcutCommand } from "../../shortcuts/types";
import { findBackendPreset } from "../../backendPresets";
import type {
  BackendListView,
  BackendProfile,
  BackendTestView,
  BackendTransport,
  DependencyProbeView,
} from "../../backendProfiles";

import { renderWithShortcuts as render } from "../../test-utils";

const WARNING =
  "外部智能体以你的身份运行，不受 Zoder 的工作区信任与命令策略保护。";

const HASH = "9f2c1d4b7a6e5f8091a2b3c4d5e6f70819a2b3c4d5e6f708192a3b4c5d6e7f80";

const stdioProfile: BackendProfile = {
  id: "claude-code",
  name: "Claude Code",
  transport: {
    kind: "stdio",
    command: "claude",
    args: ["--acp", "--verbose"],
    cwd: "D:\\work",
    envNames: ["ANTHROPIC_API_KEY"],
  },
};

const stdioTest: BackendTestView = {
  ok: true,
  problems: [],
  resolved: "C:\\bin\\claude.exe",
  hash: HASH,
  confirmed: false,
};

const listView: BackendListView = {
  version: 1,
  activeId: "bundled",
  profiles: [{ ...stdioProfile, trustedHash: HASH }],
};

function saveCalls(): unknown[][] {
  return invokeMock.mock.calls.filter(([command]) => command === "backend_save");
}

function renderDialog(profile: BackendProfile = stdioProfile) {
  const onCancel = vi.fn();
  const onConfirmed = vi.fn();
  render(
    <BackendTrustDialog
      profile={profile}
      onCancel={onCancel}
      onConfirmed={onConfirmed}
    />,
  );
  return { onCancel, onConfirmed };
}

describe("BackendTrustDialog", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => {
      if (command === "backend_test") return Promise.resolve(stdioTest);
      if (command === "backend_save") return Promise.resolve(listView);
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("shows what a stdio backend will run and the warning it cannot dismiss", async () => {
    renderDialog();

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(await screen.findByText("C:\\bin\\claude.exe")).toBeInTheDocument();
    expect(screen.getByText("--acp --verbose")).toBeInTheDocument();
    expect(screen.getByText("D:\\work")).toBeInTheDocument();
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(screen.getByText("确认外部后端“Claude Code”")).toBeInTheDocument();
    expect(screen.getByText(`命令指纹：${HASH.slice(0, 12)}`)).toBeInTheDocument();

    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    expect(invokeMock).toHaveBeenCalledWith("backend_test", {
      profile: stdioProfile,
    });
  });

  it("does not re-run the check for a profile with the same content", async () => {
    const onCancel = vi.fn();
    const onConfirmed = vi.fn();
    const { rerender } = render(
      <BackendTrustDialog
        profile={stdioProfile}
        onCancel={onCancel}
        onConfirmed={onConfirmed}
      />,
    );
    await screen.findByText("C:\\bin\\claude.exe");

    rerender(
      <BackendTrustDialog
        profile={{ ...stdioProfile }}
        onCancel={onCancel}
        onConfirmed={onConfirmed}
      />,
    );

    expect(
      invokeMock.mock.calls.filter(([command]) => command === "backend_test"),
    ).toHaveLength(1);
  });

  it("does not re-run the check for an equivalent profile with reordered fields", async () => {
    const onCancel = vi.fn();
    const onConfirmed = vi.fn();
    const { rerender } = render(
      <BackendTrustDialog
        profile={stdioProfile}
        onCancel={onCancel}
        onConfirmed={onConfirmed}
      />,
    );
    await screen.findByText("C:\\bin\\claude.exe");

    rerender(
      <BackendTrustDialog
        profile={{
          transport: {
            envNames: ["ANTHROPIC_API_KEY"],
            cwd: "D:\\work",
            args: ["--acp", "--verbose"],
            command: "claude",
            kind: "stdio",
          },
          name: "Claude Code",
          id: "claude-code",
        }}
        onCancel={onCancel}
        onConfirmed={onConfirmed}
      />,
    );

    expect(
      invokeMock.mock.calls.filter(([command]) => command === "backend_test"),
    ).toHaveLength(1);
  });

  it("never shows the previous result for a changed profile", async () => {
    let resolveNext: (view: BackendTestView) => void = () => {};
    const nextCheck = new Promise<BackendTestView>((resolve) => {
      resolveNext = resolve;
    });
    let checks = 0;
    invokeMock.mockImplementation((command: string) => {
      if (command !== "backend_test") return Promise.resolve(listView);
      checks += 1;
      return checks === 1 ? Promise.resolve(stdioTest) : nextCheck;
    });

    const onCancel = vi.fn();
    const onConfirmed = vi.fn();
    const { rerender } = render(
      <BackendTrustDialog
        profile={stdioProfile}
        onCancel={onCancel}
        onConfirmed={onConfirmed}
      />,
    );
    await screen.findByText("C:\\bin\\claude.exe");
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeEnabled();

    const changed: BackendProfile = {
      ...stdioProfile,
      transport: {
        kind: "stdio",
        command: "claude-next",
        args: ["--acp"],
        cwd: "D:\\work",
        envNames: [],
      },
    };
    rerender(
      <BackendTrustDialog
        profile={changed}
        onCancel={onCancel}
        onConfirmed={onConfirmed}
      />,
    );

    // This is the render in which the new check is still in flight: the old
    // result must not be paired with the new rows.
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeDisabled();
    expect(screen.queryByText("C:\\bin\\claude.exe")).toBeNull();
    expect(
      screen.queryByText(`命令指纹：${HASH.slice(0, 12)}`),
    ).toBeNull();
    expect(screen.getByText("正在检查…")).toBeInTheDocument();

    await act(async () => {
      resolveNext({ ...stdioTest, resolved: "C:\\bin\\claude-next.exe" });
    });

    expect(screen.getByText("C:\\bin\\claude-next.exe")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeEnabled();
  });

  it("refuses to confirm the bundled backend and says why", async () => {
    renderDialog({
      id: "bundled",
      name: "Zoder",
      transport: { kind: "bundled" },
    });

    expect(
      await screen.findByText(
        "goose（内置）不需要确认：它随 Zoder 一起提供，不会运行外部命令。",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeDisabled();
    expect(screen.queryByText("可执行文件")).toBeNull();
    expect(saveCalls()).toHaveLength(0);
  });

  it("restores focus to the opener when it closes", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();

    const view = render(
      <BackendTrustDialog
        profile={stdioProfile}
        onCancel={() => {}}
        onConfirmed={() => {}}
      />,
    );
    expect(screen.getByRole("dialog")).toHaveFocus();
    view.unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("takes focus on mount so Escape reaches the dialog", () => {
    const { onCancel } = renderDialog();

    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);

    expect(fireEvent.keyDown(dialog, { key: "Escape" })).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("leaves the global Escape command alone once it consumes the key", () => {
    const run = vi.fn();
    const stop: ShortcutCommand = {
      id: "session.stop",
      scope: "global",
      defaultBindings: [{ key: "Escape" }],
      labelKey: "停止生成",
      categoryKey: "会话",
      run,
    };
    render(
      <ShortcutProvider commands={[stop]}>
        <BackendTrustDialog
          profile={stdioProfile}
          onCancel={() => {}}
          onConfirmed={() => {}}
        />
      </ShortcutProvider>,
    );

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("closes only the top dialog layer and ignores an enclosing dialog scope", () => {
    const outerSpy = vi.fn();
    function OuterScope() {
      useShortcutScope("dialog", { onEscape: outerSpy });
      return null;
    }
    function OuterDialog({ children }: { children: ReactNode }) {
      return (
        <div>
          <OuterScope />
          {children}
        </div>
      );
    }
    render(
      <OuterDialog>
        <BackendTrustDialog
          profile={stdioProfile}
          onCancel={() => {}}
          onConfirmed={() => {}}
        />
      </OuterDialog>,
    );

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(outerSpy).not.toHaveBeenCalled();
  });

  it("consumes Escape while saving without cancelling", async () => {
    let resolveSave: (list: BackendListView) => void = () => {};
    const savePending = new Promise<BackendListView>((resolve) => {
      resolveSave = resolve;
    });
    invokeMock.mockImplementation((command: string) => {
      if (command === "backend_test") return Promise.resolve(stdioTest);
      if (command === "backend_save") return savePending;
      return Promise.resolve(undefined);
    });

    const { onCancel } = renderDialog();
    await screen.findByText("C:\\bin\\claude.exe");

    fireEvent.click(screen.getByRole("button", { name: "确认并保存" }));
    expect(screen.getByRole("button", { name: "保存中…" })).toBeDisabled();

    // While saving the key is still consumed: letting it through would close the
    // whole settings page (or stop the turn) behind a dialog that stays open.
    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();

    await act(async () => {
      resolveSave(listView);
    });
  });

  it("keeps saving pending until the save resolves and saves only once", async () => {
    let resolveSave: (list: BackendListView) => void = () => {};
    const savePending = new Promise<BackendListView>((resolve) => {
      resolveSave = resolve;
    });
    invokeMock.mockImplementation((command: string) => {
      if (command === "backend_test") return Promise.resolve(stdioTest);
      if (command === "backend_save") return savePending;
      return Promise.resolve(undefined);
    });

    const { onConfirmed } = renderDialog();
    await screen.findByText("C:\\bin\\claude.exe");

    fireEvent.click(screen.getByRole("button", { name: "确认并保存" }));

    const pending = screen.getByRole("button", { name: "保存中…" });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(saveCalls()).toHaveLength(1);
    expect(onConfirmed).not.toHaveBeenCalled();

    await act(async () => {
      resolveSave(listView);
    });

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(listView));
    expect(saveCalls()).toHaveLength(1);
  });

  it("saves the profile with the fingerprint only after confirming", async () => {
    const { onConfirmed } = renderDialog();
    await screen.findByText("C:\\bin\\claude.exe");
    expect(saveCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "确认并保存" }));

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(listView));
    expect(saveCalls()).toHaveLength(1);
    expect(saveCalls()[0][1]).toEqual({
      profile: { ...stdioProfile, trustedHash: HASH },
    });
  });

  it("cancels without saving", async () => {
    const { onCancel } = renderDialog();
    await screen.findByText("C:\\bin\\claude.exe");

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(saveCalls()).toHaveLength(0);
  });

  it("shows the static problems and blocks confirming", async () => {
    invokeMock.mockImplementation((command: string) =>
      command === "backend_test"
        ? Promise.resolve({
            ok: false,
            problems: ["stdio 后端的命令不能为空"],
            resolved: null,
            hash: HASH,
            confirmed: false,
          })
        : Promise.resolve(listView),
    );

    renderDialog();

    expect(
      await screen.findByText("stdio 后端的命令不能为空"),
    ).toBeInTheDocument();
    expect(screen.getByText("检查未通过：")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeDisabled();
    expect(saveCalls()).toHaveLength(0);
  });

  it("asks for a new confirmation when the hash does not match", async () => {
    renderDialog();

    expect(await screen.findByText("需要重新确认")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "确认并保存" }),
    ).toBeEnabled();
  });

  it("marks a profile whose stored hash matches as confirmed", async () => {
    invokeMock.mockImplementation((command: string) =>
      command === "backend_test"
        ? Promise.resolve({ ...stdioTest, confirmed: true })
        : Promise.resolve(listView),
    );

    renderDialog();

    expect(await screen.findByText("已确认")).toBeInTheDocument();
  });

  it("describes a WebSocket backend by its URL", async () => {
    invokeMock.mockImplementation((command: string) =>
      command === "backend_test"
        ? Promise.resolve({
            ok: true,
            problems: [],
            resolved: "wss://agent.example.com/acp",
            hash: HASH,
            confirmed: false,
          })
        : Promise.resolve(listView),
    );

    renderDialog({
      id: "remote",
      name: "Remote ACP",
      transport: {
        kind: "webSocket",
        url: "wss://agent.example.com/acp?token=topsecret",
        tokenRef: "remote-token",
      },
    });

    expect(
      await screen.findByText("wss://agent.example.com/acp"),
    ).toBeInTheDocument();
    expect(screen.getByText("地址")).toBeInTheDocument();
    expect(screen.queryByText("可执行文件")).toBeNull();
    expect(screen.queryByText("工作目录")).toBeNull();
    expect(screen.queryByText(/topsecret/)).toBeNull();
  });

  it("describes an SSH backend by target, remote command and workspace", async () => {
    const sshProfile: BackendProfile = {
      id: "dev",
      name: "Dev box",
      transport: {
        kind: "ssh",
        host: "dev.example.com",
        user: "zoder",
        port: 2222,
        identityFile: "C:\\keys\\id_ed25519",
        remoteCommand: "goose acp",
        remoteWorkspace: "/srv/project",
        connectTimeoutMs: 5000,
      },
    };
    invokeMock.mockImplementation((command: string) =>
      command === "backend_test"
        ? Promise.resolve({
            ok: true,
            problems: [],
            resolved: "zoder@dev.example.com:2222",
            hash: HASH,
            confirmed: false,
          })
        : Promise.resolve(listView),
    );

    renderDialog(sshProfile);

    expect(
      await screen.findByText("zoder@dev.example.com:2222"),
    ).toBeInTheDocument();
    expect(screen.getByText("远程目标")).toBeInTheDocument();
    expect(screen.getByText("goose acp")).toBeInTheDocument();
    expect(screen.getByText("/srv/project")).toBeInTheDocument();
  });

  it("describes an SSH backend without echoing its identity file", async () => {
    // NFR-005, the SSH counterpart of the WebSocket token case above. `identityFile`
    // is the one field on an SSH transport that names credential material, and the
    // trust dialog is what the user reads before confirming an external backend.
    // Driven with a real key path — a neutral string would stay green even if a
    // future row started printing the field.
    const sshProfile: BackendProfile = {
      id: "dev",
      name: "Dev box",
      transport: {
        kind: "ssh",
        host: "dev.example.com",
        user: "zoder",
        port: 2222,
        identityFile: "C:\\Users\\ops\\.ssh\\id_rsa",
        remoteCommand: "goose acp",
        remoteWorkspace: "/srv/project",
        connectTimeoutMs: 5000,
      },
    };
    invokeMock.mockImplementation((command: string) =>
      command === "backend_test"
        ? Promise.resolve({
            ok: true,
            problems: [],
            resolved: "zoder@dev.example.com:2222",
            hash: HASH,
            confirmed: false,
          })
        : Promise.resolve(listView),
    );

    renderDialog(sshProfile);

    expect(
      await screen.findByText("zoder@dev.example.com:2222"),
    ).toBeInTheDocument();
    const rendered = document.body.textContent ?? "";
    // Neither the path nor its basename reaches the screen.
    expect(rendered).not.toContain("id_rsa");
    expect(rendered).not.toContain(".ssh");
    expect(rendered).not.toContain("C:\\Users\\ops");
    // The rows a user actually needs are still there, so the guard above is not
    // passing because the dialog rendered nothing.
    expect(screen.getByText("远程目标")).toBeInTheDocument();
    expect(screen.getByText("goose acp")).toBeInTheDocument();
    expect(screen.getByText("/srv/project")).toBeInTheDocument();
  });

  it("reports a rejected check, drops the pending badge and blocks confirming", async () => {
    invokeMock.mockRejectedValue(new Error("boom"));

    renderDialog();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("后端操作失败：boom");
    expect(screen.queryByText("正在检查…")).toBeNull();
    expect(screen.queryByText(/命令指纹/)).toBeNull();
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeDisabled();
  });

  it("reports a rejected save and keeps confirming blocked", async () => {
    invokeMock.mockImplementation((command: string) =>
      command === "backend_test"
        ? Promise.resolve(stdioTest)
        : Promise.reject(new Error("disk full")),
    );

    const { onConfirmed } = renderDialog();
    await screen.findByText("C:\\bin\\claude.exe");

    fireEvent.click(screen.getByRole("button", { name: "确认并保存" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "后端操作失败：disk full",
    );
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeDisabled();
  });
});

// ---- management page (EB T022) -------------------------------------------

/**
 * A stand-in for the Rust fingerprint: the executable, its args, the working
 * directory and the URL decide it, environment names and `tokenRef` do not
 * (backend.rs `profile_fingerprint`).
 */
function hashOf(transport: BackendTransport): string {
  switch (transport.kind) {
    case "stdio":
      return `stdio:${transport.command}|${transport.args.join("\u0000")}|${transport.cwd}`;
    case "webSocket":
      return `ws:${transport.url}`;
    case "ssh":
      return `ssh:${transport.host}`;
    default:
      return "bundled";
  }
}

const CLAUDE_TRANSPORT: BackendTransport = {
  kind: "stdio",
  command: "C:\\bin\\claude.exe",
  args: ["--acp"],
  cwd: "D:\\work",
  envNames: ["ANTHROPIC_API_KEY"],
};

const REMOTE_TRANSPORT: BackendTransport = {
  kind: "webSocket",
  url: "wss://agent.example.com/acp",
  tokenRef: "zoder.backend.remote.ws.token",
};

function claudeProfile(overrides: Partial<BackendProfile> = {}): BackendProfile {
  return {
    id: "claude-code",
    name: "Claude Code",
    transport: CLAUDE_TRANSPORT,
    trustedHash: hashOf(CLAUDE_TRANSPORT),
    ...overrides,
  };
}

function remoteProfile(): BackendProfile {
  return {
    id: "remote",
    name: "Remote ACP",
    transport: REMOTE_TRANSPORT,
    trustedHash: hashOf(REMOTE_TRANSPORT),
  };
}

type FakeBackend = { activeId: string; profiles: BackendProfile[] };

function snapshot(state: FakeBackend): BackendListView {
  return {
    version: 1,
    activeId: state.activeId,
    profiles: [
      // Mirrors `backend_list`: the bundled backend is listed first with its
      // flags; it is never part of the editable user profiles.
      {
        id: "bundled",
        name: "goose",
        transport: { kind: "bundled" },
        trustedHash: null,
        builtin: true,
        trusted: true,
      },
      ...state.profiles.map((profile) => ({ ...profile })),
    ],
  };
}

type InstallOptions = {
  activeId?: string;
  profiles?: BackendProfile[];
  test?: (profile: BackendProfile) => unknown;
  envPresent?: (name: string) => boolean;
  tokenPresent?: boolean;
  /** The dependency probe behind the preset selector; defaults to "installed". */
  probe?: () => unknown;
  /** The prefill behind the preset selector; defaults to a plausible answer. */
  resolve?: (id: string) => unknown;
};

/** Every preset dependency found: the default probe answer. */
const ALL_DEPENDENCIES_PRESENT: DependencyProbeView[] = [
  { token: "goose", available: true, resolved: ["C:\\tools\\goose.exe"] },
  { token: "gemini", available: true, resolved: ["C:\\tools\\gemini.exe"] },
  { token: "node", available: true, resolved: ["C:\\node\\node.exe"] },
  { token: "npx", available: true, resolved: ["C:\\node\\npx.cmd"] },
];

/** What the default resolver hands back for a preset: a spawnable command. */
function resolvedPreset(id: string): unknown {
  const preset = findBackendPreset(id);
  if (!preset) return Promise.reject(new Error(`unknown preset id: ${id}`));
  return {
    command: `C:\\tools\\${preset.command}.exe`,
    args: [...preset.args],
  };
}

/**
 * A little in-memory `backends.json`: saves, deletes and selects change what the
 * next `backend_list` returns, so the page is exercised end to end.
 */
function install(options: InstallOptions = {}): FakeBackend {
  const state: FakeBackend = {
    activeId: options.activeId ?? "bundled",
    profiles: options.profiles ? [...options.profiles] : [],
  };
  invokeMock.mockImplementation((command: string, payload?: unknown) => {
    const args = (payload ?? {}) as Record<string, unknown>;
    switch (command) {
      case "backend_list":
        return Promise.resolve(snapshot(state));
      case "backend_save": {
        const incoming = args.profile as BackendProfile;
        const index = state.profiles.findIndex(
          (profile) => profile.id === incoming.id,
        );
        if (index >= 0) state.profiles[index] = incoming;
        else state.profiles.push(incoming);
        return Promise.resolve(snapshot(state));
      }
      case "backend_delete": {
        const id = args.id as string;
        state.profiles = state.profiles.filter((profile) => profile.id !== id);
        if (state.activeId === id) state.activeId = "bundled";
        return Promise.resolve(snapshot(state));
      }
      case "backend_select":
        state.activeId = args.id as string;
        return Promise.resolve(snapshot(state));
      case "backend_test": {
        const profile = args.profile as BackendProfile;
        if (options.test) return Promise.resolve(options.test(profile));
        const hash = hashOf(profile.transport);
        const view: BackendTestView = {
          ok: true,
          problems: [],
          resolved: "C:\\bin\\claude.exe",
          hash,
          confirmed: profile.trustedHash === hash,
        };
        return Promise.resolve(view);
      }
      case "backend_env_present":
        return Promise.resolve(
          options.envPresent ? options.envPresent(args.name as string) : false,
        );
      case "backend_token_present":
        return Promise.resolve(options.tokenPresent === true);
      case "backend_probe_presets":
        return Promise.resolve(
          options.probe ? options.probe() : ALL_DEPENDENCIES_PRESENT,
        );
      case "backend_resolve_preset":
        return Promise.resolve(
          options.resolve
            ? options.resolve(args.id as string)
            : resolvedPreset(args.id as string),
        );
      default:
        return Promise.resolve(undefined);
    }
  });
  return state;
}

function callsTo(command: string): unknown[][] {
  return invokeMock.mock.calls.filter(([name]) => name === command);
}

function argumentOf(command: string, index = 0): Record<string, unknown> {
  return (callsTo(command)[index]?.[1] ?? {}) as Record<string, unknown>;
}

describe("BackendSettings", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    storeState.status = "ready";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    storeState.status = "ready";
  });

  it("lists the built-in backend first and marks the active external one", async () => {
    install({ activeId: "claude-code", profiles: [claudeProfile()] });
    render(<BackendSettings />);

    const name = await screen.findByText("Claude Code");
    expect(screen.getByText("goose（内置）")).toBeInTheDocument();
    expect(screen.getByText("预装")).toBeInTheDocument();
    expect(
      screen.getByText("C:\\bin\\claude.exe --acp D:\\work"),
    ).toBeInTheDocument();
    expect(screen.getByText("stdio")).toBeInTheDocument();

    const row = name.closest("li");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText("活动中")).toBeInTheDocument();
    expect(screen.getAllByText("活动中")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "切换到内置 goose" }),
    ).toBeInTheDocument();
  });

  it("activates a backend through backend_select and re-reads the list", async () => {
    install({ profiles: [claudeProfile()] });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "启用 Claude Code" }),
    );

    await waitFor(() => expect(callsTo("backend_select")).toHaveLength(1));
    expect(argumentOf("backend_select")).toEqual({ id: "claude-code" });
    await waitFor(() =>
      expect(callsTo("backend_list").length).toBeGreaterThan(1),
    );
    expect(await screen.findByRole("button", { name: "切换到内置 goose" })).toBeInTheDocument();
  });

  it("asks before switching while a reply streams", async () => {
    storeState.status = "streaming";
    install({ profiles: [claudeProfile()] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "启用 Claude Code" }),
    );

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(callsTo("backend_select")).toHaveLength(0);

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "启用 Claude Code" }));
    await waitFor(() => expect(callsTo("backend_select")).toHaveLength(1));
  });

  it("restores the built-in backend", async () => {
    install({ activeId: "claude-code", profiles: [claudeProfile()] });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "切换到内置 goose" }),
    );

    await waitFor(() => expect(callsTo("backend_select")).toHaveLength(1));
    expect(argumentOf("backend_select")).toEqual({ id: "bundled" });
  });

  it("confirms a new command through the trust dialog before saving", async () => {
    install();
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "My Agent" },
    });
    expect(screen.getByLabelText("后端 id")).toHaveValue("my-agent");
    fireEvent.change(screen.getByLabelText("命令"), {
      target: { value: "C:\\bin\\agent.exe" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(
      await screen.findByText("确认外部后端“My Agent”"),
    ).toBeInTheDocument();
    // Static only: the check goes out with no trusted hash, so nothing spawns.
    expect(
      (argumentOf("backend_test").profile as BackendProfile).trustedHash,
    ).toBeNull();
    expect(callsTo("backend_save")).toHaveLength(0);

    const confirmButton = screen.getByRole("button", { name: "确认并保存" });
    await waitFor(() => expect(confirmButton).toBeEnabled());
    fireEvent.click(confirmButton);

    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(saved.id).toBe("my-agent");
    expect(saved.trustedHash).toBe(
      hashOf({
        kind: "stdio",
        command: "C:\\bin\\agent.exe",
        args: [],
        cwd: "",
        envNames: [],
      }),
    );
    await waitFor(() =>
      expect(callsTo("backend_list").length).toBeGreaterThan(1),
    );
  });

  it("keeps the form open and saves nothing when the static check fails", async () => {
    install({
      test: () => ({
        ok: false,
        problems: ["stdio 后端的命令不能为空"],
        resolved: null,
        hash: "x",
        confirmed: false,
      }),
    });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Broken" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(
      await screen.findByText("stdio 后端的命令不能为空"),
    ).toBeInTheDocument();
    expect(screen.getByText("检查未通过：")).toBeInTheDocument();
    expect(screen.queryByText(/确认外部后端/)).toBeNull();
    expect(callsTo("backend_save")).toHaveLength(0);
    expect(callsTo("backend_test")).toHaveLength(1);
  });

  it("saves an edit with unchanged commands without asking again", async () => {
    install({ activeId: "claude-code", profiles: [claudeProfile()] });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 Claude Code" }),
    );
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Claude Code 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(saved.name).toBe("Claude Code 2");
    expect(saved.id).toBe("claude-code");
    expect(saved.trustedHash).toBe(hashOf(CLAUDE_TRANSPORT));
    expect(callsTo("backend_test")).toHaveLength(1);
    expect(screen.queryByText("确认外部后端“Claude Code 2”")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("writes new environment values and clears removed names", async () => {
    install({
      profiles: [claudeProfile()],
      envPresent: (name) => name === "ANTHROPIC_API_KEY",
    });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 Claude Code" }),
    );

    // Presence only: the stored value is never rendered, not even as a hint.
    const storedValue = await screen.findByLabelText("环境变量的值");
    await waitFor(() =>
      expect(storedValue).toHaveAttribute("placeholder", "已保存"),
    );
    expect(storedValue).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "添加环境变量" }));
    fireEvent.change(screen.getAllByLabelText("环境变量名")[1], {
      target: { value: "AGENT_TOKEN" },
    });
    fireEvent.change(screen.getAllByLabelText("环境变量的值")[1], {
      target: { value: "topsecretvalue" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "移除环境变量 ANTHROPIC_API_KEY" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(callsTo("backend_env_set")).toHaveLength(1));
    expect(argumentOf("backend_env_set")).toEqual({
      profileId: "claude-code",
      name: "AGENT_TOKEN",
      value: "topsecretvalue",
    });
    await waitFor(() => expect(callsTo("backend_env_clear")).toHaveLength(1));
    expect(argumentOf("backend_env_clear")).toEqual({
      profileId: "claude-code",
      name: "ANTHROPIC_API_KEY",
    });

    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(
      saved.transport.kind === "stdio" ? saved.transport.envNames : null,
    ).toEqual(["AGENT_TOKEN"]);
    expect(document.body.textContent).not.toContain("topsecretvalue");
  });

  it("saves a WebSocket backend directly and keeps the token in the vault", async () => {
    install();
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("传输方式"), {
      target: { value: "webSocket" },
    });
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Remote ACP" },
    });
    fireEvent.change(screen.getByLabelText("地址"), {
      target: { value: "wss://agent.example.com/acp" },
    });
    fireEvent.change(screen.getByLabelText("token"), {
      target: { value: "tok-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    // FR-012 covers stdio; the Rust side validates the URL, so no dialog.
    expect(callsTo("backend_test")).toHaveLength(0);
    expect(screen.queryByText(/确认外部后端/)).toBeNull();
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(saved.transport).toEqual({
      kind: "webSocket",
      url: "wss://agent.example.com/acp",
      tokenRef: "zoder.backend.remote-acp.ws.token",
    });
    await waitFor(() => expect(callsTo("backend_token_set")).toHaveLength(1));
    expect(argumentOf("backend_token_set")).toEqual({
      profileId: "remote-acp",
      token: "tok-123",
    });
    expect(document.body.textContent).not.toContain("tok-123");
  });

  it("clears a stored token without ever showing it", async () => {
    install({ profiles: [remoteProfile()], tokenPresent: true });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 Remote ACP" }),
    );
    expect(await screen.findByText("已保存 token")).toBeInTheDocument();
    expect(screen.getByLabelText("token")).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "删除 token" }));
    expect(screen.getByText("已标记删除 token")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(callsTo("backend_token_clear")).toHaveLength(1),
    );
    expect(argumentOf("backend_token_clear")).toEqual({ profileId: "remote" });
    expect(callsTo("backend_token_set")).toHaveLength(0);
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(
      saved.transport.kind === "webSocket" ? saved.transport.tokenRef : "x",
    ).toBeNull();
  });

  it("stores a token retyped after 删除 token instead of clearing it", async () => {
    install({ profiles: [remoteProfile()], tokenPresent: true });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 Remote ACP" }),
    );
    expect(await screen.findByText("已保存 token")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除 token" }));
    expect(screen.getByText("已标记删除 token")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("token"), {
      target: { value: "tok-new" },
    });
    // A typed token supersedes the delete marker, so the status and the button
    // agree with what the save will do.
    expect(screen.queryByText("已标记删除 token")).toBeNull();
    expect(screen.getByText("已保存 token")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "删除 token" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(callsTo("backend_token_set")).toHaveLength(1),
    );
    expect(argumentOf("backend_token_set")).toEqual({
      profileId: "remote",
      token: "tok-new",
    });
    expect(callsTo("backend_token_clear")).toHaveLength(0);
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(
      saved.transport.kind === "webSocket" ? saved.transport.tokenRef : null,
    ).toBe("zoder.backend.remote.ws.token");
  });

  it("hides 删除 token while a token is typed and restores it when cleared", async () => {
    install({ profiles: [remoteProfile()], tokenPresent: true });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 Remote ACP" }),
    );
    expect(await screen.findByText("已保存 token")).toBeInTheDocument();
    // With an empty field the delete action is live: it marks the stored token
    // for clearing on save.
    expect(
      screen.getByRole("button", { name: "删除 token" }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("token"), {
      target: { value: "tok-new" },
    });
    // While a value is typed the save sets a token, so a visible delete button
    // would do nothing; it is hidden instead of inert.
    expect(screen.queryByRole("button", { name: "删除 token" })).toBeNull();

    fireEvent.change(screen.getByLabelText("token"), {
      target: { value: "" },
    });
    expect(
      screen.getByRole("button", { name: "删除 token" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除 token" }));
    expect(screen.getByText("已标记删除 token")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(callsTo("backend_token_clear")).toHaveLength(1),
    );
    expect(callsTo("backend_token_set")).toHaveLength(0);
  });

  it("writes no token when the profile save is rejected", async () => {
    install();
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, payload?: unknown) =>
      command === "backend_save"
        ? Promise.reject(new Error("disk full"))
        : fallback(command, payload),
    );
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("传输方式"), {
      target: { value: "webSocket" },
    });
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Remote ACP" },
    });
    fireEvent.change(screen.getByLabelText("地址"), {
      target: { value: "wss://agent.example.com/acp" },
    });
    fireEvent.change(screen.getByLabelText("token"), {
      target: { value: "tok-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("后端操作失败：disk full")).toBeInTheDocument();
    expect(callsTo("backend_save")).toHaveLength(1);
    // The profile never reached backends.json, so nothing may be in the vault.
    expect(callsTo("backend_token_set")).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("asks before an add overwrites an existing id and aborts on decline", async () => {
    install({ profiles: [claudeProfile()] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Claude Code" },
    });
    fireEvent.change(screen.getByLabelText("命令"), {
      target: { value: "C:\\bin\\claude.exe" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(confirm).toHaveBeenCalledWith(
      "后端 id“claude-code”已存在，保存会覆盖该后端；确定继续吗？",
    );
    expect(callsTo("backend_save")).toHaveLength(0);
    expect(callsTo("backend_test")).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("saves the overwrite once the duplicate id is confirmed", async () => {
    install({ profiles: [remoteProfile()] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "新增后端" }),
    );
    fireEvent.change(screen.getByLabelText("传输方式"), {
      target: { value: "webSocket" },
    });
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Remote" },
    });
    expect(screen.getByLabelText("后端 id")).toHaveValue("remote");
    fireEvent.change(screen.getByLabelText("地址"), {
      target: { value: "wss://other.example.com/acp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(confirm).toHaveBeenCalledWith(
      "后端 id“remote”已存在，保存会覆盖该后端；确定继续吗？",
    );
    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(saved.id).toBe("remote");
    expect(saved.name).toBe("Remote");
    expect(
      saved.transport.kind === "webSocket" ? saved.transport.url : null,
    ).toBe("wss://other.example.com/acp");
  });

  it("does not ask about a duplicate id when editing", async () => {
    install({ profiles: [claudeProfile()] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 Claude Code" }),
    );
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Claude Code 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("drops a stale test result after a save", async () => {
    install({ profiles: [claudeProfile()] });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "测试 Claude Code 的连接" }),
    );
    expect(await screen.findByText("连接正常")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "编辑 Claude Code" }));
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Claude Code 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("连接正常")).toBeNull());
    expect(await screen.findByText("Claude Code 2")).toBeInTheDocument();
  });

  it("hints instead of probing an unconfirmed profile", async () => {
    install({ profiles: [claudeProfile({ trustedHash: null })] });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "测试 Claude Code 的连接" }),
    );

    expect(
      screen.getByText("这条命令还没有确认；保存并确认后才能测试连接。"),
    ).toBeInTheDocument();
    expect(callsTo("backend_test")).toHaveLength(0);
  });

  it("shows the live result of a confirmed profile", async () => {
    install({
      profiles: [claudeProfile()],
      test: (profile) => ({
        ok: true,
        problems: [],
        resolved: "C:\\bin\\claude.exe",
        hash: hashOf(profile.transport),
        confirmed: true,
        live: {
          agentName: "goose",
          agentVersion: "1.24.0",
          protocolVersion: 1,
          capabilities: null,
        },
        reason: null,
        elapsedMs: 42,
      }),
    });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "测试 Claude Code 的连接" }),
    );

    expect(
      await screen.findByText("连接正常 · 耗时 42 毫秒"),
    ).toBeInTheDocument();
    expect(screen.getByText("智能体：goose 1.24.0")).toBeInTheDocument();
    expect(screen.getByText("协议版本 1")).toBeInTheDocument();
  });

  it("shows the problems of a failed test with copyable details", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    install({
      profiles: [claudeProfile()],
      test: (profile) => ({
        ok: false,
        problems: ["无法启动外部进程"],
        resolved: "C:\\bin\\claude.exe",
        hash: hashOf(profile.transport),
        confirmed: true,
        reason: "握手超时",
        elapsedMs: 5000,
      }),
    });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "测试 Claude Code 的连接" }),
    );

    expect(await screen.findByText(/^连接失败/)).toBeInTheDocument();
    expect(screen.getByText("错误详情")).toBeInTheDocument();
    expect(screen.getByText("无法启动外部进程")).toBeInTheDocument();
    expect(screen.getByText("原因：握手超时")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制错误详情" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("无法启动外部进程\n握手超时"),
    );
  });

  it("keeps key material out of the probe's rendered and copied diagnostics", async () => {
    // NFR-005, defence in depth. The probe cannot carry key material today, but
    // its exit is one `ssh` stderr away from it, and both exits (screen and
    // clipboard) go through the same filter. Driven with real key-material
    // shapes rather than a neutral string — a neutral string stays green with
    // the filter removed, which is the false green this branch already recorded.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    install({
      profiles: [claudeProfile()],
      test: (profile) => ({
        ok: false,
        problems: [
          'Load key "~/.ssh/id_ed25519": bad permissions',
          "could not read C:\\Users\\ops\\.ssh\\id_rsa",
          "-----BEGIN OPENSSH PRIVATE KEY-----",
          "port 2222 refused the connection",
        ],
        resolved: "C:\\bin\\claude.exe",
        hash: hashOf(profile.transport),
        confirmed: true,
        reason: "identity file ~/.ssh/id_ed25519 was refused by the remote host",
        elapsedMs: 5000,
      }),
    });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "测试 Claude Code 的连接" }),
    );

    expect(await screen.findByText("错误详情")).toBeInTheDocument();
    const rendered = document.body.textContent ?? "";
    // (a) No fragment of the key material survives — neither the path nor its
    // basename, on either exit.
    expect(rendered).not.toContain("id_ed25519");
    expect(rendered).not.toContain("id_rsa");
    expect(rendered).not.toContain(".ssh");
    expect(rendered).not.toContain("OPENSSH PRIVATE KEY");
    // The reason line was dropped whole, so it reads as the hidden-detail
    // sentence rather than as an empty reason.
    expect(screen.getByText("原因：详细信息已隐去")).toBeInTheDocument();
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

  it("keeps a benign probe diagnosis on the screen and in the clipboard", async () => {
    // The other half of the filter: a diagnosis a user can act on must survive
    // the fallback untouched, on the screen and in the clipboard.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    install({
      profiles: [claudeProfile()],
      test: (profile) => ({
        ok: false,
        problems: ["无法启动外部进程"],
        resolved: "C:\\bin\\claude.exe",
        hash: hashOf(profile.transport),
        confirmed: true,
        reason: "握手失败",
        elapsedMs: 5000,
      }),
    });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "测试 Claude Code 的连接" }),
    );

    expect(await screen.findByText("原因：握手失败")).toBeInTheDocument();
    expect(screen.getByText("无法启动外部进程")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制错误详情" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("无法启动外部进程\n握手失败"),
    );
  });

  it("cancels a live test only after it was issued", async () => {
    let resolveTest: (view: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveTest = resolve;
    });
    install({ profiles: [claudeProfile()], test: () => pending });
    render(<BackendSettings />);

    expect(screen.queryByRole("button", { name: "取消" })).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "测试 Claude Code 的连接" }),
    );

    const cancel = await screen.findByRole("button", { name: "取消" });
    expect(callsTo("backend_test_cancel")).toHaveLength(0);
    fireEvent.click(cancel);
    await waitFor(() =>
      expect(callsTo("backend_test_cancel")).toHaveLength(1),
    );
    expect(callsTo("backend_test_cancel")[0]?.[1]).toEqual({
      scope: "backend",
    });

    await act(async () => {
      resolveTest({
        ok: false,
        problems: [],
        resolved: "C:\\bin\\claude.exe",
        hash: hashOf(CLAUDE_TRANSPORT),
        confirmed: true,
        reason: "已取消",
        elapsedMs: 5,
      });
    });
    expect(await screen.findByText("原因：已取消")).toBeInTheDocument();
  });

  it("deletes a backend only after the confirmation", async () => {
    install({ profiles: [claudeProfile()] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "删除 Claude Code" }),
    );
    expect(confirm).toHaveBeenCalledWith("删除后端“Claude Code”？");
    expect(callsTo("backend_delete")).toHaveLength(0);

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "删除 Claude Code" }));
    await waitFor(() => expect(callsTo("backend_delete")).toHaveLength(1));
    expect(argumentOf("backend_delete")).toEqual({ id: "claude-code" });
    await waitFor(() => expect(screen.queryByText("Claude Code")).toBeNull());
  });

  it("lists an SSH backend read-only", async () => {
    install({
      profiles: [
        {
          id: "dev",
          name: "Dev box",
          trustedHash: null,
          transport: {
            kind: "ssh",
            host: "dev.example.com",
            user: "zoder",
            port: 2222,
            remoteCommand: "goose acp",
            remoteWorkspace: "/srv/project",
            connectTimeoutMs: 5000,
          },
        },
      ],
    });
    render(<BackendSettings />);

    expect(await screen.findByText("Dev box")).toBeInTheDocument();
    expect(screen.getByText(/zoder@dev\.example\.com:2222/)).toBeInTheDocument();
    expect(screen.getByText("SSH")).toBeInTheDocument();
    expect(
      screen.getByText(
        "SSH 后端暂不支持在此编辑；SSH 配置会随远程工作区功能提供。",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑 Dev box" })).toBeNull();
    expect(screen.queryByRole("button", { name: "启用 Dev box" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "删除 Dev box" }),
    ).toBeInTheDocument();
  });

  it("reports a rejected list and a rejected select", async () => {
    invokeMock.mockRejectedValue(new Error("boom"));
    render(<BackendSettings />);

    expect(await screen.findByText("后端操作失败：boom")).toBeInTheDocument();
    cleanup();

    install({ profiles: [claudeProfile()] });
    const fallback = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, payload?: unknown) =>
      command === "backend_select"
        ? Promise.reject(new Error("select boom"))
        : fallback(command, payload),
    );
    const listsBefore = callsTo("backend_list").length;
    invokeMock.mockClear();
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "启用 Claude Code" }),
    );

    expect(
      await screen.findByText("后端操作失败：select boom"),
    ).toBeInTheDocument();
    // Nothing was re-read: the marker still sits where the list left it.
    expect(listsBefore).toBe(1);
    expect(callsTo("backend_list")).toHaveLength(1);
  });

  // ---- FR-016 presets in the form -----------------------------------------

  /** The preferred `npx` answer: `node.exe`, the script, then the preset args. */
  const NODE_WITH_NPX_CLI = {
    command: "C:\\node\\node.exe",
    args: [
      "C:\\node\\node_modules\\npm\\bin\\npx-cli.js",
      "-y",
      "@agentclientprotocol/claude-agent-acp@0.116.0",
    ],
  };

  it("offers the preset selector only for a new stdio backend", async () => {
    install({ profiles: [claudeProfile()] });
    render(<BackendSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 Claude Code" }),
    );
    expect(screen.queryByLabelText("从预设开始")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    const selector = screen.getByLabelText("从预设开始");
    // Labels are the products' own names: 自定义 plus the four table labels.
    expect(
      within(selector)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["自定义", "Goose", "Claude Code", "Codex", "Gemini CLI"]);

    fireEvent.change(screen.getByLabelText("传输方式"), {
      target: { value: "webSocket" },
    });
    expect(screen.queryByLabelText("从预设开始")).toBeNull();
  });

  it("prefills name, id, command and arguments from a preset", async () => {
    install({
      resolve: (id) => (id === "claude-code" ? NODE_WITH_NPX_CLI : resolvedPreset(id)),
    });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "claude-code" },
    });

    expect(argumentOf("backend_resolve_preset")).toEqual({ id: "claude-code" });
    expect(screen.getByLabelText("后端名称")).toHaveValue("Claude Code");
    expect(screen.getByLabelText("后端 id")).toHaveValue("claude-code");
    await waitFor(() =>
      expect(screen.getByLabelText("命令")).toHaveValue("C:\\node\\node.exe"),
    );
    expect(screen.getByLabelText("参数")).toHaveValue(
      "C:\\node\\node_modules\\npm\\bin\\npx-cli.js\n-y\n@agentclientprotocol/claude-agent-acp@0.116.0",
    );
    expect(screen.getByLabelText("传输方式")).toHaveValue("stdio");
  });

  it("names the preset dependencies the probe did not find", async () => {
    install({
      probe: () =>
        ALL_DEPENDENCIES_PRESENT.map((entry) =>
          entry.token === "npx"
            ? { ...entry, available: false, resolved: [] }
            : entry,
        ),
    });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "codex" },
    });

    expect(
      await screen.findByText("缺少：npx。请先安装后再选择该预设。"),
    ).toBeInTheDocument();
  });

  it("shows the checking state until the probe resolves", async () => {
    let settle: (probes: DependencyProbeView[]) => void = () => {};
    install({
      probe: () =>
        new Promise<DependencyProbeView[]>((resolve) => {
          settle = resolve;
        }),
    });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    expect(screen.getByText("正在检测依赖…")).toBeInTheDocument();

    await act(async () => {
      settle(ALL_DEPENDENCIES_PRESENT);
    });
    expect(screen.queryByText("正在检测依赖…")).toBeNull();
  });

  it("degrades to a notice when the dependency probe fails", async () => {
    install({ probe: () => Promise.reject(new Error("where.exe is gone")) });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    expect(await screen.findByText("无法检测依赖")).toBeInTheDocument();

    // Advisory only: manual entry keeps working.
    fireEvent.change(screen.getByLabelText("后端名称"), {
      target: { value: "Manual" },
    });
    expect(screen.getByLabelText("后端 id")).toHaveValue("manual");
  });

  it("leaves the command empty and explains a preset that cannot be resolved", async () => {
    install({
      resolve: () =>
        Promise.reject(
          new Error(
            "npx resolved only to a cmd.exe shim; install Node.js so node.exe and npx-cli.js are available",
          ),
        ),
    });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "claude-code" },
    });

    expect(
      await screen.findByText(
        "未能自动填入该预设的命令：请先安装它需要的组件，或手动填写命令与参数。",
      ),
    ).toBeInTheDocument();
    // The guidance sentence is shared by both refusal reasons, so the
    // resolver's own text is shown as the diagnosis.
    expect(
      screen.getByText(
        "诊断：npx resolved only to a cmd.exe shim; install Node.js so node.exe and npx-cli.js are available",
      ),
    ).toBeInTheDocument();
    // Id and name come from the table, but nothing unspawnable is prefilled.
    expect(screen.getByLabelText("后端名称")).toHaveValue("Claude Code");
    expect(screen.getByLabelText("命令")).toHaveValue("");
    expect(screen.getByLabelText("参数")).toHaveValue("");
  });

  it("keeps manual command and argument edits when a slow resolve lands", async () => {
    let settle: (value: unknown) => void = () => {};
    install({
      resolve: () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "claude-code" },
    });

    // Typed while the resolve is still pending (up to 4 × 5 s of where.exe).
    fireEvent.change(screen.getByLabelText("命令"), {
      target: { value: "C:\\mine\\claude.exe" },
    });
    fireEvent.change(screen.getByLabelText("参数"), {
      target: { value: "--verbose" },
    });

    await act(async () => {
      settle(NODE_WITH_NPX_CLI);
    });

    // The prefill is stale now: both fields keep what the user typed.
    expect(screen.getByLabelText("命令")).toHaveValue("C:\\mine\\claude.exe");
    expect(screen.getByLabelText("参数")).toHaveValue("--verbose");
  });

  it("round-trips a preset argument that contains a space", async () => {
    const spaced = { command: "C:\\tools\\codex.exe", args: ["-y", "a b"] };
    install({ resolve: () => spaced });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "codex" },
    });

    await waitFor(() =>
      expect(screen.getByLabelText("命令")).toHaveValue("C:\\tools\\codex.exe"),
    );
    // One argument per line: a space inside an argument survives the join.
    expect(screen.getByLabelText("参数")).toHaveValue("-y\na b");

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(
      await screen.findByText("确认外部后端“Codex”"),
    ).toBeInTheDocument();
    // The trust dialog shows the same argv, space preserved.
    expect(screen.getByText("-y a b")).toBeInTheDocument();

    const confirmButton = screen.getByRole("button", { name: "确认并保存" });
    await waitFor(() => expect(confirmButton).toBeEnabled());
    fireEvent.click(confirmButton);

    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(saved.transport.kind).toBe("stdio");
    if (saved.transport.kind === "stdio") {
      // Split back on newlines: still exactly one argument for "a b".
      expect(saved.transport.args).toEqual(["-y", "a b"]);
    }
  });

  it("links to the preset's source", async () => {
    install();
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "goose" },
    });

    const link = await screen.findByRole("link", { name: "来源" });
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/aaif-goose/goose/tree/v1.62.0",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer noopener");

    // The link follows the selection.
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "gemini" },
    });
    expect(screen.getByRole("link", { name: "来源" })).toHaveAttribute(
      "href",
      "https://geminicli.com/docs/cli/acp-mode",
    );
  });

  it("shows the verified version and the authentication hint of a preset", async () => {
    install();
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "codex" },
    });
    expect(await screen.findByText("已验证版本：2.13.0")).toBeInTheDocument();
    expect(
      screen.getByText(
        "需要 Codex 登录；适配器会启动并固定自己的 codex app-server 版本。",
      ),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "gemini" },
    });
    expect(await screen.findByText("以你安装的版本为准")).toBeInTheDocument();
    expect(screen.getByText("需要先登录 Gemini CLI。")).toBeInTheDocument();
    expect(screen.queryByText("已验证版本：2.13.0")).toBeNull();
  });

  it("probes once per dialog and resolves on every preset switch", async () => {
    install();
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "goose" },
    });
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "codex" },
    });

    await waitFor(() =>
      expect(callsTo("backend_resolve_preset")).toHaveLength(2),
    );
    expect(callsTo("backend_probe_presets")).toHaveLength(1);
    expect(argumentOf("backend_resolve_preset", 1)).toEqual({ id: "codex" });
  });

  it("still confirms a preset-filled command through the trust dialog", async () => {
    install({
      resolve: (id) => (id === "claude-code" ? NODE_WITH_NPX_CLI : resolvedPreset(id)),
    });
    render(<BackendSettings />);
    await waitFor(() => expect(callsTo("backend_list")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "新增后端" }));
    fireEvent.change(screen.getByLabelText("从预设开始"), {
      target: { value: "claude-code" },
    });
    await waitFor(() =>
      expect(screen.getByLabelText("命令")).toHaveValue("C:\\node\\node.exe"),
    );

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(
      await screen.findByText("确认外部后端“Claude Code”"),
    ).toBeInTheDocument();
    // The gate is unchanged: a static check first, with no trusted hash.
    expect(
      (argumentOf("backend_test").profile as BackendProfile).trustedHash,
    ).toBeNull();
    expect(callsTo("backend_save")).toHaveLength(0);

    const confirmButton = screen.getByRole("button", { name: "确认并保存" });
    await waitFor(() => expect(confirmButton).toBeEnabled());
    fireEvent.click(confirmButton);

    await waitFor(() => expect(callsTo("backend_save")).toHaveLength(1));
    const saved = argumentOf("backend_save").profile as BackendProfile;
    expect(saved.id).toBe("claude-code");
    expect(saved.name).toBe("Claude Code");
    expect(saved.transport.kind).toBe("stdio");
    if (saved.transport.kind === "stdio") {
      expect(saved.transport.command).toBe("C:\\node\\node.exe");
      expect(saved.transport.args).toEqual(NODE_WITH_NPX_CLI.args);
    }
  });

  it("localizes backend validation and operation errors in English", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    install({
      profiles: [claudeProfile()],
      test: (profile) => ({
        ok: false,
        problems: ["后端名称不能为空", "SSH 后端的用户名不能以 - 开头"],
        resolved: "C:\\bin\\claude.exe",
        hash: hashOf(profile.transport),
        confirmed: true,
        reason: "明文 ws:// 只允许本机回环地址；远程后端请使用 wss://",
        elapsedMs: 5,
      }),
    });
    setLanguage("en");
    try {
      render(<BackendSettings />);

      fireEvent.click(
        await screen.findByRole("button", {
          name: "Test the Claude Code connection",
        }),
      );

      expect(
        await screen.findByText("Backend name is required"),
      ).toBeInTheDocument();
      expect(
        screen.getByText("The SSH backend field (Username) must not start with -"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "Reason: Plain ws:// is only allowed for loopback addresses; use wss:// for remote backends",
        ),
      ).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", { name: "Copy error details" }),
      );
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          [
            "Backend name is required",
            "The SSH backend field (Username) must not start with -",
            "Plain ws:// is only allowed for loopback addresses; use wss:// for remote backends",
          ].join("\n"),
        ),
      );
    } finally {
      setLanguage("zh");
    }
  });

  // R4c: the backend page is part of the remote surface, so its copy has to
  // parse in English too. The EN entry is load-bearing: without it the action
  // keeps its Chinese label and the lookup below fails.
  it("renders the English copy when the language is English", async () => {
    install({ activeId: "claude-code", profiles: [claudeProfile()] });
    setLanguage("en");
    try {
      render(<BackendSettings />);

      expect(
        await screen.findByRole("button", { name: "Switch to built-in goose" }),
      ).toBeInTheDocument();
    } finally {
      setLanguage("zh");
    }
  });
});
