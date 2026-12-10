import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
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

import { BackendTrustDialog } from "./BackendSettings";
import type {
  BackendListView,
  BackendProfile,
  BackendTestView,
} from "../../backendProfiles";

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
        "内置后端不需要确认：它随 Zoder 一起提供，不会运行外部命令。",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认并保存" })).toBeDisabled();
    expect(screen.queryByText("可执行文件")).toBeNull();
    expect(saveCalls()).toHaveLength(0);
  });

  it("takes focus on mount so Escape reaches the dialog", () => {
    const { onCancel } = renderDialog();

    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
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
