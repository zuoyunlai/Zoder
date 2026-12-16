import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { Check, Copy, Pencil, Plus, Server, Trash2 } from "lucide-react";
import { useT } from "../../i18n";
import { useFeature } from "../../features";
import { logError } from "../../log";
import { redactErrorDetails } from "../../redaction";
import { useAppStore } from "../../state/store";
import { deleteBackend, listBackends, saveBackend } from "../../backendAdmin";
import {
  describeBackendTarget,
  type BackendListView,
  type BackendProfile,
} from "../../backendProfiles";
import { remoteTest } from "../../remoteAdmin";
import { remoteDisplayError, type RemoteTestView } from "../../remoteStatus";
import { resolveSshErrorMessage } from "../ConnectionBanner";
import { BackendTrustDialog, slugify } from "./BackendSettings";
import { useShortcutScope } from "../../shortcuts/ShortcutProvider";
import { localizeBackendMessage } from "../../backendMessages";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The `BackendTransport::Ssh` values the form does not expose as fields. */
const DEFAULT_REMOTE_COMMAND = "goose acp";
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

type TestState =
  | { phase: "running" }
  | { phase: "done"; view: RemoteTestView }
  | { phase: "failed"; message: string };

/** Everything the form needs that is not on the transport itself. */
type SshDraft = {
  name: string;
  id: string;
  host: string;
  user: string;
  port: string;
  identityFile: string;
  remoteCommand: string;
  remoteWorkspace: string;
  connectTimeoutMs: number;
  idLocked: boolean;
};

function toDraft(profile: BackendProfile): SshDraft | null {
  if (profile.transport.kind !== "ssh") return null;
  const transport = profile.transport;
  return {
    name: profile.name,
    id: profile.id,
    host: transport.host,
    user: transport.user,
    port: String(transport.port),
    identityFile: transport.identityFile ?? "",
    remoteCommand: transport.remoteCommand,
    remoteWorkspace: transport.remoteWorkspace,
    connectTimeoutMs: transport.connectTimeoutMs,
    idLocked: true,
  };
}

/** A duplicate starts from its source's fields under a fresh, unlocked id. */
function draftCopy(draft: SshDraft, copyName: string): SshDraft {
  return { ...draft, name: copyName, id: "", idLocked: false };
}

function emptyDraft(): SshDraft {
  return {
    name: "",
    id: "",
    host: "",
    user: "",
    port: "22",
    identityFile: "",
    remoteCommand: DEFAULT_REMOTE_COMMAND,
    remoteWorkspace: "",
    connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
    idLocked: false,
  };
}

/**
 * Remote workspace settings (FR-001, FR-002, FR-012).
 *
 * Gated twice on purpose: `SettingsDialog` hides the section, and this component
 * renders nothing while the flag is off, so a disabled flag cannot subscribe,
 * invoke or start `ssh` even when mounted directly (FR-009, NFR-007, AC-009).
 */
export function RemoteWorkspaceSettings() {
  const enabled = useFeature("RemoteWorkspace");
  if (!enabled) return null;
  return <RemoteWorkspacePanel />;
}

function RemoteWorkspacePanel(): ReactElement {
  const t = useT();
  const remoteState = useAppStore((state) => state.remoteState);
  const remoteProfileId = useAppStore((state) => state.remoteProfileId);
  const remoteError = useAppStore((state) => state.remoteError);
  const remotePath = useAppStore((state) =>
    state.workspaceScope === "remote" ? state.workspace : "",
  );
  const connectRemote = useAppStore((state) => state.connectRemote);
  const cancelRemoteConnect = useAppStore(
    (state) => state.cancelRemoteConnect,
  );
  const disconnectRemote = useAppStore((state) => state.disconnectRemote);

  const [list, setList] = useState<BackendListView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [draft, setDraft] = useState<SshDraft | null>(null);
  const [trust, setTrust] = useState<BackendProfile | null>(null);

  const refresh = useCallback(() => {
    void listBackends()
      .then((next) => {
        setList(next);
        setLoaded(true);
      })
      .catch((refreshError: unknown) => {
        logError("remote-workspace-list", refreshError);
        setLoadError(errorMessage(refreshError));
        setLoaded(true);
      });
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const profiles = (list?.profiles ?? []).filter(
    (profile) => profile.transport.kind === "ssh",
  );
  const connecting = remoteState === "connecting";
  // A dial and a probe take the same single cancel handle on the Rust side, so
  // the panel keeps them apart. `tests` is keyed per profile, so this is checked
  // across rows rather than against the row's own entry.
  const probeInFlight = Object.values(tests).some(
    (entry) => entry.phase === "running",
  );
  // The connection state itself lives in the store, so the classified failure
  // arrives here from `remote://changed` rather than from a local promise.
  const displayError = remoteDisplayError(remoteState, remoteError);
  const connectedName =
    profiles.find((profile) => profile.id === remoteProfileId)?.name ??
    remoteProfileId;

  async function disconnect() {
    setError(null);
    await disconnectRemote();
  }

  async function runTest(profile: BackendProfile) {
    setError(null);
    setTests((current) => ({ ...current, [profile.id]: { phase: "running" } }));
    try {
      const view = await remoteTest(profile);
      setTests((current) => ({
        ...current,
        [profile.id]: { phase: "done", view },
      }));
    } catch (testError: unknown) {
      logError("remote-test", testError);
      setTests((current) => ({
        ...current,
        [profile.id]: { phase: "failed", message: errorMessage(testError) },
      }));
    }
  }

  async function remove(profile: BackendProfile) {
    if (!window.confirm(t("删除 SSH 配置“{name}”？", { name: profile.name }))) {
      return;
    }
    setBusy(profile.id);
    setError(null);
    try {
      await deleteBackend(profile.id);
      // The stored profile is gone: the connection it vouched for must not
      // outlive it (FR-011). Only the profile that is actually dialled vouches for
      // the live child — deleting an unrelated saved host must not drop a session.
      if (profile.id === remoteProfileId) await disconnectRemote();
      refresh();
    } catch (deleteError: unknown) {
      logError("remote-workspace-delete", deleteError);
      setError(errorMessage(deleteError));
    } finally {
      setBusy(null);
    }
  }

  async function copyProblems(id: string, view: RemoteTestView) {
    // Copying leaves the app, so it goes through the same filter as the render
    // path — otherwise the "sanitized" panel leaks on one click.
    const redacted = redactErrorDetails(
      [...view.problems, view.reason ?? ""]
        .filter((line) => line !== "")
        .join("\n"),
    );
    const text =
      redacted === ""
        ? t("详细信息已隐去")
        : redacted
            .split(/\r?\n/)
            .filter((line) => line !== "")
            .map((line) => localizeBackendMessage(line, t))
            .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  /** The form closes; the trust confirmation is the next step of the same save. */
  function onSaved(saved: BackendListView, profile: BackendProfile) {
    setList(saved);
    setDraft(null);
    setTests((current) => {
      const next = { ...current };
      delete next[profile.id];
      return next;
    });
    setTrust(saved.profiles.find((item) => item.id === profile.id) ?? profile);
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Server className="h-4 w-4 text-muted-foreground" />
            {t("远程工作区")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("配置到远程后端的 SSH 连接")}
          </p>
          {remoteState === "connected" ? (
            <p className="mt-1 truncate font-mono text-xs text-emerald-600 dark:text-emerald-400">
              {connectedName ? `${connectedName} · ${remotePath}` : remotePath}
            </p>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              {remoteState === "connecting"
                ? t("正在连接…")
                : remoteState === "error"
                  ? t("连接失败")
                  : t("未连接")}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {remoteState === "connected" ? (
            <button
              type="button"
              onClick={() => void disconnect()}
              className="rounded-md border border-border px-2.5 py-1 text-xs"
            >
              {t("断开")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setError(null);
              setDraft(emptyDraft());
            }}
            disabled={connecting || !loaded}
            className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("新建 SSH 配置")}
          </button>
        </div>
      </div>

      {displayError ? (
        <p role="alert" className="text-xs text-destructive">
          {resolveSshErrorMessage(
            t,
            displayError.errorType,
            displayError.errorDetails,
            null,
          )}
        </p>
      ) : null}

      {loadError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("远程工作区操作失败：{message}", {
            message: localizeBackendMessage(loadError, t),
          })}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t("远程工作区操作失败：{message}", {
            message: localizeBackendMessage(error, t),
          })}
        </p>
      ) : null}

      {!list && !loaded ? (
        <p className="text-xs text-muted-foreground">{t("正在加载…")}</p>
      ) : null}

      {loaded && profiles.length === 0 ? (
        <div className="space-y-2 rounded-md border border-dashed border-border p-4 text-xs text-muted-foreground">
          <p>{t("还没有 SSH 远程工作区配置。")}</p>
          <p>
            {t(
              "配置只保存主机、用户、端口、密钥文件路径与远程目录；不保存密码，也不读取私钥内容。",
            )}
          </p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setDraft(emptyDraft());
            }}
            className="rounded-md border border-border px-2.5 py-1 text-xs"
          >
            {t("新建 SSH 配置")}
          </button>
        </div>
      ) : null}

      {profiles.length > 0 ? (
        <ul className="space-y-2">
          {profiles.map((profile) => {
            const transport = profile.transport;
            if (transport.kind !== "ssh") return null;
            const isConnected =
              remoteState === "connected" && remoteProfileId === profile.id;
            // The way out of a dial that has not answered: FR-002 / AC-002. Keyed on
            // this row's profile because the cancel reaches the one shared Rust slot,
            // so offering it on a row that is not dialling would cancel some other run.
            const dialling =
              remoteState === "connecting" && remoteProfileId === profile.id;
            const test = tests[profile.id];
            const summary = describeBackendTarget(transport).rows
              .map((row) => row.value)
              .filter((value): value is string => value !== null && value !== "")
              .join(" · ");
            return (
              <li
                key={profile.id}
                className="space-y-2 rounded-md border border-border bg-background/60 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {profile.name}
                      <span className="rounded border border-border px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                        SSH
                      </span>
                      {isConnected ? (
                        <span className="rounded border border-emerald-500/40 px-1.5 py-0.5 text-[11px] font-normal text-emerald-600 dark:text-emerald-400">
                          {t("已连接")}
                        </span>
                      ) : null}
                      {profile.trustedHash ? null : (
                        <span className="rounded border border-amber-500/40 px-1.5 py-0.5 text-[11px] font-normal text-amber-600 dark:text-amber-400">
                          {t("需要确认信任")}
                        </span>
                      )}
                    </p>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {`${transport.user}@${transport.host}:${transport.port}`}
                    </p>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {summary}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    {isConnected ? (
                      <button
                        type="button"
                        onClick={() => void disconnect()}
                        disabled={busy !== null}
                        className="rounded-md border border-border px-2 py-0.5 text-xs disabled:opacity-50"
                      >
                        {t("断开")}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          aria-label={t("连接 {name}", { name: profile.name })}
                          disabled={connecting || busy !== null || probeInFlight}
                          onClick={() => void connectRemote(profile.id)}
                          className="rounded-md border border-border px-2 py-0.5 text-xs disabled:opacity-50"
                        >
                          {dialling ? t("正在连接…") : t("连接")}
                        </button>
                        {dialling ? (
                          // Named apart from the save dialog's bare `t("取消")`, so the
                          // two controls cannot collapse into one accessible name.
                          <button
                            type="button"
                            aria-label={t("取消连接 {name}", {
                              name: profile.name,
                            })}
                            onClick={() => void cancelRemoteConnect()}
                            className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-destructive"
                          >
                            {t("取消连接")}
                          </button>
                        ) : null}
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={t("测试 {name} 的连接", { name: profile.name })}
                      disabled={
                        connecting || busy !== null || test?.phase === "running"
                      }
                      onClick={() => void runTest(profile)}
                      className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      {test?.phase === "running" ? t("测试中…") : t("测试连接")}
                    </button>
                    {profile.trustedHash ? null : (
                      <button
                        type="button"
                        aria-label={t("确认信任 {name}", { name: profile.name })}
                        disabled={connecting || busy !== null}
                        onClick={() => {
                          setError(null);
                          setTrust(profile);
                        }}
                        className="rounded-md border border-amber-500/40 px-2 py-0.5 text-xs text-amber-600 hover:text-foreground disabled:opacity-50 dark:text-amber-400"
                      >
                        {t("确认信任")}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={t("复制 {name}", { name: profile.name })}
                      title={t("复制")}
                      disabled={connecting || busy !== null}
                      onClick={() => {
                        const source = toDraft(profile);
                        if (!source) return;
                        setError(null);
                        setDraft(
                          draftCopy(source, `${source.name} ${t("副本")}`),
                        );
                      }}
                      className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("编辑 {name}", { name: profile.name })}
                      title={t("编辑")}
                      disabled={connecting || busy !== null}
                      onClick={() => {
                        setError(null);
                        setDraft(toDraft(profile));
                      }}
                      className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("删除 {name}", { name: profile.name })}
                      title={t("删除")}
                      disabled={connecting || busy !== null}
                      onClick={() => void remove(profile)}
                      className="rounded p-1 text-muted-foreground hover:text-destructive disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {test?.phase === "running" ? (
                  <p className="text-xs text-muted-foreground">
                    {t("正在测试连接…")}
                  </p>
                ) : null}

                {test?.phase === "failed" ? (
                  <p role="alert" className="text-xs text-destructive">
                    {t("远程工作区操作失败：{message}", {
                      message: localizeBackendMessage(test.message, t),
                    })}
                  </p>
                ) : null}

                {test?.phase === "done" ? (
                  <div className="space-y-1 text-xs">
                    <p
                      className={
                        test.view.ok
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-destructive"
                      }
                    >
                      {test.view.ok ? t("连接正常") : t("连接失败")}
                      {test.view.elapsedMs !== null &&
                      test.view.elapsedMs !== undefined
                        ? ` · ${t("耗时 {ms} 毫秒", { ms: test.view.elapsedMs })}`
                        : ""}
                    </p>
                    {test.view.reason ? (
                      <p className="text-muted-foreground">
                        {t("原因：{reason}", {
                          reason: localizeBackendMessage(
                            redactErrorDetails(test.view.reason) ||
                              t("详细信息已隐去"),
                            t,
                          ),
                        })}
                      </p>
                    ) : null}
                    {test.view.problems.length > 0 ? (
                      <details className="rounded-md border border-border p-2">
                        <summary className="cursor-pointer text-muted-foreground">
                          {t("错误详情")}
                        </summary>
                        <ul className="mt-1 list-disc space-y-1 pl-4 text-destructive">
                          {test.view.problems.map((problem, index) => (
                            <li key={`${index}-${problem}`}>
                              {localizeBackendMessage(
                                redactErrorDetails(problem) ||
                                  t("详细信息已隐去"),
                                t,
                              )}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          aria-label={t("复制错误详情")}
                          onClick={() => void copyProblems(profile.id, test.view)}
                          className="mt-1 flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                        >
                          {copied === profile.id ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {copied === profile.id ? t("已复制") : t("复制")}
                        </button>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {draft && !trust ? (
        // `key` resets the form: every field seeds from `draft` through a `useState`
        // initializer, so editing one host while the form is already open would keep
        // showing — and saving — the previous profile's values.
        <SshProfileForm
          key={draft.id ?? "new"}
          draft={draft}
          // `backend_upsert` replaces any same-id profile whatever its transport
          // (`backend.rs:upsert_profile`), so the collision warning has to consider
          // the stdio profiles too. The filtered list here would let an SSH profile
          // silently convert the user's active local backend.
          existingIds={(list?.profiles ?? []).map((profile) => profile.id)}
          onCancel={() => setDraft(null)}
          onSaved={onSaved}
        />
      ) : null}

      {trust ? (
        <BackendTrustDialog
          profile={trust}
          onCancel={() => setTrust(null)}
          onConfirmed={(confirmed) => {
            setTrust(null);
            setList(confirmed);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The SSH profile form FR-001 asks for. There is no password field anywhere: key
 * or agent authentication is the only supported path, and `identityFile` is a path
 * string that only `ssh.exe` opens (NFR-001, AC-001, AC-012).
 *
 * Validation stays in the backend. The form only refuses an empty required field
 * and a port outside 1–65535; the whitelist rules (control characters, values
 * starting with `-`, the POSIX absolute path) belong to
 * `backend::validate_profile`; `backendMessages` localizes its sentences for display.
 */
function SshProfileForm({
  draft,
  existingIds,
  onCancel,
  onSaved,
}: {
  draft: SshDraft;
  existingIds: string[];
  onCancel: () => void;
  onSaved: (list: BackendListView, profile: BackendProfile) => void;
}): ReactElement {
  const t = useT();
  const [name, setName] = useState(draft.name);
  const [id, setId] = useState(draft.id);
  // Until the user types an id, it follows the name, exactly like the external
  // backend form: an SSH profile is stored under the same id rules (FR-001).
  const [idEdited, setIdEdited] = useState(draft.idLocked || draft.id !== "");
  const [host, setHost] = useState(draft.host);
  const [user, setUser] = useState(draft.user);
  const [port, setPort] = useState(draft.port);
  const [identityFile, setIdentityFile] = useState(draft.identityFile);
  const [remoteCommand, setRemoteCommand] = useState(draft.remoteCommand);
  const [remoteWorkspace, setRemoteWorkspace] = useState(draft.remoteWorkspace);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: () => {
      if (!saving) onCancel();
    },
  });

  useEffect(() => {
    openerRef.current = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    // AC-010: closing hands focus back to the button that opened the dialog.
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  function build(): BackendProfile | null {
    const missing: string[] = [];
    if (!name.trim()) missing.push(t("名称不能为空。"));
    if (!id.trim()) missing.push(t("标识不能为空。"));
    if (!host.trim()) missing.push(t("主机不能为空。"));
    if (!user.trim()) missing.push(t("用户名不能为空。"));
    if (!remoteCommand.trim()) missing.push(t("远程命令不能为空。"));
    if (!remoteWorkspace.trim()) missing.push(t("远程工作目录不能为空。"));
    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      missing.push(t("端口必须是 1–65535 的整数。"));
    }
    setProblems(missing);
    if (missing.length > 0) return null;
    return {
      id: id.trim(),
      name: name.trim(),
      transport: {
        kind: "ssh",
        host: host.trim(),
        user: user.trim(),
        port: parsedPort,
        identityFile: identityFile.trim() ? identityFile.trim() : null,
        remoteCommand: remoteCommand.trim(),
        remoteWorkspace: remoteWorkspace.trim(),
        connectTimeoutMs: draft.connectTimeoutMs,
      },
      // Never carried over: a new or edited profile is confirmed by the trust
      // dialog that follows this save (FR-012).
      trustedHash: null,
    };
  }

  async function submit() {
    if (saving) return;
    const profile = build();
    if (!profile) return;
    if (
      !draft.idLocked &&
      existingIds.includes(profile.id) &&
      !window.confirm(
        t("SSH 配置标识“{id}”已存在，保存会覆盖该配置；确定继续吗？", {
          id: profile.id,
        }),
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      const saved = await saveBackend(profile);
      onSaved(saved, profile);
    } catch (saveError: unknown) {
      logError("remote-workspace-save", saveError);
      // The backend owns the whitelist; its sentence is the field error.
      setProblems([errorMessage(saveError)]);
    } finally {
      setSaving(false);
    }
  }

  const fields: Array<{
    key: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    inputMode?: "text" | "numeric";
    disabled?: boolean;
    hint?: string;
  }> = [
    {
      key: "name",
      label: t("名称"),
      value: name,
      onChange: (value) => {
        setName(value);
        if (!idEdited) setId(slugify(value));
      },
    },
    {
      key: "id",
      label: t("标识"),
      value: id,
      onChange: (value) => {
        setIdEdited(true);
        setId(value);
      },
      disabled: draft.idLocked,
      hint: t("只允许小写字母、数字与 . _ -。"),
    },
    { key: "host", label: t("主机"), value: host, onChange: setHost },
    { key: "user", label: t("用户名"), value: user, onChange: setUser },
    { key: "port", label: t("端口"), value: port, onChange: setPort, inputMode: "numeric" },
    {
      key: "identityFile",
      label: t("私钥文件路径（可选）"),
      value: identityFile,
      onChange: setIdentityFile,
      hint: t("只保存路径；私钥由系统 OpenSSH 或 agent 读取，Zoder 不保存其内容。"),
    },
    {
      key: "remoteCommand",
      label: t("远程启动命令"),
      value: remoteCommand,
      onChange: setRemoteCommand,
      placeholder: DEFAULT_REMOTE_COMMAND,
    },
    {
      key: "remoteWorkspace",
      label: t("远程工作目录"),
      value: remoteWorkspace,
      onChange: setRemoteWorkspace,
      placeholder: "/home/user/project",
    },
  ];

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ssh-profile-title"
        className="app-dialog max-h-full w-full max-w-lg overflow-y-auto rounded-2xl p-6"
      >
        <h2 id="ssh-profile-title" className="text-lg font-semibold">
          {draft.idLocked ? t("编辑 SSH 配置") : t("新建 SSH 配置")}
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("远程命令会在远端以你的 SSH 用户身份执行；认证只用密钥或 agent，没有密码字段。")}
        </p>

        <div className="mt-4 space-y-3">
          {fields.map((field) => (
            <label key={field.key} className="block space-y-1">
              <span className="block text-xs text-muted-foreground">
                {field.label}
              </span>
              <input
                type="text"
                inputMode={field.inputMode ?? "text"}
                value={field.value}
                placeholder={field.placeholder}
                disabled={field.disabled || saving}
                onChange={(event) => field.onChange(event.target.value)}
                className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm disabled:opacity-60"
              />
              {field.hint ? (
                <span className="block text-[11px] text-muted-foreground">
                  {field.hint}
                </span>
              ) : null}
            </label>
          ))}
        </div>

        {problems.length > 0 ? (
          <ul
            role="alert"
            className="mt-3 list-disc space-y-1 pl-4 text-xs text-destructive"
          >
            {problems.map((problem, index) => (
              <li key={`${index}-${problem}`}>
                {localizeBackendMessage(problem, t)}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void submit()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {saving ? t("保存中…") : t("保存")}
          </button>
        </div>
      </section>
    </div>
  );
}
