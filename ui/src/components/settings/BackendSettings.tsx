import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { errorText as errorMessage } from "../../errors";
import { invoke } from "@tauri-apps/api/core";
import { Pencil, Plus, Server, Trash2 } from "lucide-react";
import { useT } from "../../i18n";
import { useFeature } from "../../features";
import { logError } from "../../log";
import { redactErrorDetails } from "../../redaction";
import { useAppStore } from "../../state/store";
import { BUNDLED_BACKEND_ID } from "../../workspace";
import { useShortcutScope } from "../../shortcuts/ShortcutProvider";
import { localizeBackendMessage } from "../../backendMessages";
import { ConnectionTestResult } from "./ConnectionTestResult";
import {
  backendEnvPresent,
  backendTokenPresent,
  cancelBackendTest,
  clearBackendEnv,
  clearBackendToken,
  deleteBackend,
  listBackends,
  probeBackendPresets,
  resolveBackendPreset,
  saveBackend,
  selectBackend,
  setDefaultBackend,
  setBackendEnv,
  setBackendToken,
  testBackend,
} from "../../backendAdmin";
import {
  BACKEND_PRESETS,
  findBackendPreset,
  missingPresetDependencies,
  PRESET_DEPENDENCY_LABELS,
  USER_INSTALLED_VERSION,
  type PresetAuthHint,
} from "../../backendPresets";
import {
  backendLabel,
  backendProfileKey,
  describeBackendTarget,
  isBuiltinBackend,
  shortFingerprint,
  type BackendListView,
  type BackendProfile,
  type BackendTestView,
  type BackendTransport,
  type DependencyProbeView,
} from "../../backendProfiles";

/** Mirrors `backend::valid_profile_id`: the same rule, checked before the round trip. */
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function validProfileId(id: string): boolean {
  return PROFILE_ID_PATTERN.test(id);
}

/**
 * The id derived from a display name: lower case, one separator per run of
 * anything else, and a legal first character (Rust rejects a leading `-`, `.` or
 * `_`). Truncated to the 64 characters `valid_profile_id` accepts.
 *
 * Exported for the remote workspace panel, which saves SSH profiles through the
 * same `backend_save` path and must produce the same ids (FR-001).
 */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+/, "")
    .replace(/[-._]+$/, "")
    .slice(0, 64);
}

/**
 * The trust moment for an external backend (FR-012): show exactly what will run,
 * then store the fingerprint of that target as `trustedHash`.
 *
 * `backend_test` is safe on mount — an unconfirmed profile gets static
 * validation only, so nothing is spawned and no credential is read. The warning
 * cannot be dismissed: the only ways out are confirming or cancelling, and
 * cancelling saves and starts nothing.
 */
export function BackendTrustDialog({
  profile,
  onCancel,
  onConfirmed,
}: {
  profile: BackendProfile;
  onCancel: () => void;
  onConfirmed: (list: BackendListView) => void;
}): ReactElement {
  const t = useT();
  // The result is stored together with the key it was computed for. Resetting it
  // inside the effect is one render too late: that render would pair the new
  // profile's rows with the previous `resolved`/`hash` and an enabled confirm
  // button. Deriving `null` while the key differs closes that window.
  const [checked, setChecked] = useState<{
    key: string;
    view: BackendTestView;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  useShortcutScope("dialog", {
    onEscape: () => {
      if (!saving) onCancel();
    },
  });
  // Keyed on the profile content, deterministically: a caller that rebuilds the
  // profile on every render must not retrigger the check (which would loop
  // through this component's own setState), and an equivalent profile with
  // reordered fields must not either (a second live probe for a confirmed one).
  const profileKey = backendProfileKey(profile);
  const test =
    checked !== null && checked.key === profileKey ? checked.view : null;

  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSaving(false);
    void invoke<BackendTestView>("backend_test", { profile })
      .then((next) => {
        if (!cancelled) setChecked({ key: profileKey, view: next });
      })
      .catch((checkError: unknown) => {
        logError("backend-test", checkError);
        if (!cancelled) setError(errorMessage(checkError));
      });
    return () => {
      cancelled = true;
    };
    // `profile` is read only as the payload for `profileKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileKey]);

  async function confirm() {
    // The disabled attribute already blocks a second click; the guard keeps a
    // programmatic or raced click from issuing a second `backend_save`.
    if (saving || !test || !test.ok) return;
    setSaving(true);
    setError(null);
    try {
      // The profile goes back verbatim; only the trusted fingerprint is added.
      const list = await invoke<BackendListView>("backend_save", {
        profile: { ...profile, trustedHash: test.hash },
      });
      onConfirmed(list);
    } catch (saveError) {
      logError("backend-save", saveError);
      setError(errorMessage(saveError));
      setSaving(false);
    }
  }

  const isBundled = profile.transport.kind === "bundled";
  const rows = describeBackendTarget(profile.transport, test?.resolved).rows;
  const canConfirm =
    !isBundled && test !== null && test.ok && !saving && error === null;

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="backend-trust-title"
        className="app-dialog w-full max-w-lg rounded-2xl p-6"
      >
        <h2 id="backend-trust-title" className="text-lg font-semibold">
          {t("确认外部后端“{name}”", { name: profile.name })}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            "保存前请核对这条命令就是你要运行的；确认后命令的任何改动都需要重新确认。",
          )}
        </p>

        <div className="mt-3 space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          <p className="font-medium text-amber-700 dark:text-amber-300">
            {t(
              "外部智能体以你的身份运行，不受 Zoder 的工作区信任与命令策略保护。",
            )}
          </p>
          <p className="text-muted-foreground">
            {t("它可能读写你的文件并访问网络；请只确认你信任的命令。")}
          </p>
        </div>

        {/* A rejected check leaves no result, so a pending badge beside the
            error would claim a check that is not running. */}
        {error === null ? (
          <div className="mt-4 flex items-center gap-2">
            <span
              className={`rounded border px-1.5 py-0.5 text-xs ${
                test?.confirmed
                  ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                  : "border-amber-500/40 text-amber-600 dark:text-amber-400"
              }`}
            >
              {test === null
                ? t("正在检查…")
                : test.confirmed
                  ? t("已确认")
                  : t("需要重新确认")}
            </span>
            {test ? (
              <span className="text-xs text-muted-foreground">
                {t("命令指纹：{hash}", { hash: shortFingerprint(test.hash) })}
              </span>
            ) : null}
          </div>
        ) : null}

        {isBundled ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {t(
              "goose（内置）不需要确认：它随 Zoder 一起提供，不会运行外部命令。",
            )}
          </p>
        ) : (
          <dl className="mt-3 space-y-2">
            {rows.map((row) => (
              <div
                key={row.labelKey}
                className="grid gap-1 sm:grid-cols-[minmax(0,7rem)_minmax(0,1fr)]"
              >
                <dt className="text-xs text-muted-foreground">
                  {t(row.labelKey)}
                </dt>
                <dd className="break-all whitespace-pre-wrap rounded-md border border-border bg-muted/40 px-2 py-1 font-mono text-xs">
                  {row.value ?? t("（无）")}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {test && !test.ok ? (
          <div className="mt-3 text-xs text-destructive">
            <p className="font-medium">{t("检查未通过：")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-4">
              {test.problems.map((problem, index) => (
                <li key={`${index}-${problem}`}>
                  {localizeBackendMessage(problem, t)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {test?.reason ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {t("原因：{reason}", {
              reason: localizeBackendMessage(test.reason, t),
            })}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {t("后端操作失败：{message}", {
              message: localizeBackendMessage(error, t),
            })}
          </p>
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
            disabled={!canConfirm}
            onClick={() => void confirm()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {saving ? t("保存中…") : t("确认并保存")}
          </button>
        </div>
      </section>
    </div>
  );
}

// ---- EB T022: backend management (FR-013) --------------------------------

/**
 * Credential writes that belong to one form submission. Values exist only here,
 * between the form and the vault: the profile keeps names, the page never reads
 * a value back (FR-011, NFR-004).
 */
type PendingCredentials = {
  clearEnv: string[];
  setEnv: Array<{ name: string; value: string }>;
  /** A new token to store; `null` leaves whatever is stored untouched. */
  token: string | null;
  /** The user asked to delete the stored token. */
  clearToken: boolean;
};

async function applyCredentials(
  profileId: string,
  pending: PendingCredentials,
): Promise<void> {
  for (const name of pending.clearEnv) {
    await clearBackendEnv(profileId, name);
  }
  for (const entry of pending.setEnv) {
    await setBackendEnv(profileId, entry.name, entry.value);
  }
  if (pending.token !== null) await setBackendToken(profileId, pending.token);
  if (pending.clearToken) await clearBackendToken(profileId);
}

type BackendDraft = {
  profile: BackendProfile;
  credentials: PendingCredentials;
};

function transportLabel(transport: BackendTransport): string {
  switch (transport.kind) {
    case "stdio":
      return "stdio";
    case "webSocket":
      return "WebSocket";
    case "ssh":
      return "SSH";
    case "terminal":
      return "终端托管";
    case "bundled":
      return "bundled";
  }
}

/** One line under a row: everything `describeBackendTarget` would confirm. */
function targetSummary(transport: BackendTransport): string {
  return describeBackendTarget(transport)
    .rows.map((row) => row.value)
    .filter((value): value is string => value !== null && value !== "")
    .join(" ");
}

type EnvRow = { key: number; name: string; value: string };

type Translate = (text: string, params?: Record<string, string | number>) => string;

/**
 * The authentication sentence for a preset (FR-016). The preset table carries
 * the stable key, so the copy lives here and is translated once.
 */
function authHintText(t: Translate, hint: PresetAuthHint): string {
  switch (hint) {
    case "goose-provider-config":
      return t("需要先在 goose 中配置 provider（模型与密钥）；Zoder 不代管这些凭据。");
    case "claude-login":
      return t("需要先登录 Claude CLI；订阅额度与 Agent SDK 计费不同，请按需选择。");
    case "codex-app-server":
      return t("需要 Codex 登录；适配器会启动并固定自己的 codex app-server 版本。");
    case "gemini-login":
      return t("需要先登录 Gemini CLI。");
  }
}

/**
 * The dependency probe (FR-016): one answer per create dialog, not one per
 * preset switch. A failed probe degrades to a notice and never blocks manual
 * entry — it is advisory, the FR-012 confirmation is the gate.
 */
type ProbeState =
  | { phase: "running" }
  | { phase: "done"; probes: DependencyProbeView[] }
  | { phase: "failed" };

/**
 * Add/edit form (FR-001). It only collects a draft: the static check, the trust
 * dialog and the credential writes are the page's business, so an edit never
 * saves before the target has been confirmed (FR-012).
 *
 * A stored value is never rendered: an empty value input with the 已保存
 * placeholder is all the UI knows about a saved secret.
 */
function BackendFormDialog({
  editing,
  hidden,
  saving,
  problems,
  error,
  onCancel,
  onSubmit,
}: {
  editing?: BackendProfile;
  /** Kept mounted but not rendered while the trust dialog owns the screen, so
   *  cancelling the confirmation returns to the same draft. */
  hidden: boolean;
  saving: boolean;
  problems: string[];
  error: string | null;
  onCancel: () => void;
  onSubmit: (draft: BackendDraft) => void;
}): ReactElement | null {
  const t = useT();
  const terminalBackendEnabled = useFeature("TerminalBackend");
  const dialogRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const nextEnvKey = useRef(0);
  useShortcutScope("dialog", {
    onEscape: () => {
      if (!saving) onCancel();
    },
    isEnabled: () => !hidden,
  });
  const editingProcess =
    editing?.transport.kind === "stdio" || editing?.transport.kind === "terminal"
      ? editing.transport
      : null;
  const editingWs =
    editing?.transport.kind === "webSocket" ? editing.transport : null;
  const originalEnvNames = editingProcess?.envNames ?? [];

  const [kind, setKind] = useState<"stdio" | "webSocket" | "terminal">(
    editing?.transport.kind === "webSocket"
      ? "webSocket"
      : editing?.transport.kind === "terminal"
        ? "terminal"
        : "stdio",
  );
  const [name, setName] = useState(editing?.name ?? "");
  const [id, setId] = useState(editing?.id ?? "");
  const [idEdited, setIdEdited] = useState(editing !== undefined);
  const [command, setCommand] = useState(editingProcess?.command ?? "");
  const [args, setArgs] = useState((editingProcess?.args ?? []).join("\n"));
  const [cwd, setCwd] = useState(editingProcess?.cwd ?? "");
  const [envRows, setEnvRows] = useState<EnvRow[]>(() =>
    originalEnvNames.map((envName) => ({
      key: nextEnvKey.current++,
      name: envName,
      value: "",
    })),
  );
  const [presence, setPresence] = useState<Record<string, boolean>>({});
  const [url, setUrl] = useState(editingWs?.url ?? "");
  const [token, setToken] = useState("");
  const [tokenPresent, setTokenPresent] = useState(false);
  const [tokenCleared, setTokenCleared] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  // Presets are a create-mode template: an edit keeps its stored command.
  const creating = editing === undefined;
  const [presetId, setPresetId] = useState("");
  const [probe, setProbe] = useState<ProbeState>({ phase: "running" });
  const [resolveFailed, setResolveFailed] = useState(false);
  // The resolver's own sentence. The selector shows one localized guidance line
  // for every refusal reason, so the raw text is what tells the two apart.
  const [resolveDetail, setResolveDetail] = useState<string | null>(null);
  const resolveToken = useRef(0);

  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  // One probe per dialog: the answer only depends on the machine, and the
  // dialog stays mounted while the trust dialog owns the screen, so a second
  // `where.exe` round trip would buy nothing.
  useEffect(() => {
    if (!creating) return;
    let cancelled = false;
    setProbe({ phase: "running" });
    void probeBackendPresets()
      .then((probes) => {
        if (!cancelled) setProbe({ phase: "done", probes });
      })
      .catch((probeError: unknown) => {
        logError("backend-preset-probe", probeError);
        if (!cancelled) setProbe({ phase: "failed" });
      });
    return () => {
      cancelled = true;
    };
  }, [creating]);

  /**
   * A preset only fills the form (FR-016): nothing is saved, spawned, installed
   * or upgraded here, and the draft still goes through the FR-012 trust dialog.
   *
   * The command comes from the resolver because a bare `npx` is not spawnable.
   * When the resolver refuses — the command is not on PATH, or `npx` resolved
   * only to the `cmd.exe` shim — the fields stay empty and the hint below the
   * selector says what to install; there is no bypass.
   */
  function choosePreset(next: string) {
    setPresetId(next);
    setResolveFailed(false);
    setResolveDetail(null);
    // A late answer for a previously chosen preset must not overwrite this one.
    resolveToken.current += 1;
    const preset = findBackendPreset(next);
    if (!preset) return;
    setKind("stdio");
    setName(preset.label);
    setId(preset.id);
    setIdEdited(true);
    setCommand("");
    setArgs("");
    const token = resolveToken.current;
    void resolveBackendPreset(preset.id)
      .then((resolved) => {
        if (resolveToken.current !== token) return;
        setCommand(resolved.command);
        setArgs(resolved.args.join("\n"));
      })
      .catch((resolveError: unknown) => {
        logError("backend-preset-resolve", resolveError);
        if (resolveToken.current !== token) return;
        setCommand("");
        setArgs("");
        setResolveFailed(true);
        setResolveDetail(errorMessage(resolveError));
      });
  }

  /**
   * Typing into 命令 or 参数 invalidates a resolve still in flight: the answer
   * is only ever a prefill, so it must not land on top of a manual edit (the
   * same token the preset switch bumps). Without this a slow `where.exe` answer
   * arriving seconds later would silently replace what the user wrote.
   */
  function editCommand(value: string) {
    resolveToken.current += 1;
    setCommand(value);
  }

  function editArgs(value: string) {
    resolveToken.current += 1;
    setArgs(value);
  }

  // Presence only, one probe per declared name: the value never leaves the vault.
  const editingId = editing?.id ?? null;
  const envNamesKey = originalEnvNames.join("\u0000");
  useEffect(() => {
    if (!editingId || envNamesKey === "") return;
    let cancelled = false;
    void Promise.all(
      envNamesKey.split("\u0000").map(async (envName) => {
        const present = await backendEnvPresent(editingId, envName).catch(
          () => false,
        );
        return [envName, present] as const;
      }),
    ).then((entries) => {
      if (!cancelled) setPresence(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [editingId, envNamesKey]);

  useEffect(() => {
    if (!editingId || kind !== "webSocket") return;
    let cancelled = false;
    void backendTokenPresent(editingId)
      .then((present) => {
        if (!cancelled) setTokenPresent(present);
      })
      .catch((tokenError: unknown) => {
        logError("backend-token-present", tokenError);
      });
    return () => {
      cancelled = true;
    };
  }, [editingId, kind]);

  function changeName(value: string) {
    setName(value);
    if (!idEdited) setId(slugify(value));
  }

  function addEnvRow() {
    setEnvRows((rows) => [
      ...rows,
      { key: nextEnvKey.current++, name: "", value: "" },
    ]);
  }

  function updateEnvRow(key: number, patch: Partial<EnvRow>) {
    setEnvRows((rows) =>
      rows.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  }

  function removeEnvRow(key: number) {
    setEnvRows((rows) => rows.filter((row) => row.key !== key));
  }

  // A non-empty token field always means "set": the delete marker only applies
  // while the field is empty, so retyping a token after 删除 token cannot leave
  // the profile pointing at a credential this same save clears.
  const deletingToken = tokenCleared && token === "";

  function submit() {
    setLocalError(null);
    const trimmedName = name.trim();
    const trimmedId = id.trim();
    if (!trimmedName || !trimmedId) {
      setLocalError(t("后端名称和 id 不能为空。"));
      return;
    }
    if (!validProfileId(trimmedId)) {
      setLocalError(
        t("后端 id 只允许小写字母、数字、点、下划线和连字符，并以字母或数字开头。"),
      );
      return;
    }

    const envNames = envRows
      .map((row) => row.name.trim())
      .filter((envName) => envName !== "");
    const credentials: PendingCredentials = {
      clearEnv: originalEnvNames.filter((envName) => !envNames.includes(envName)),
      setEnv: envRows
        .filter((row) => row.name.trim() !== "" && row.value !== "")
        .map((row) => ({ name: row.name.trim(), value: row.value })),
      token: token === "" ? null : token,
      clearToken: deletingToken,
    };

    let transport: BackendTransport;
    if (kind === "stdio" || kind === "terminal") {
      transport = {
        kind,
        command: command.trim(),
        args: args
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== ""),
        cwd: cwd.trim(),
        envNames,
      };
    } else {
      // A token reference is only a marker that the vault holds the value; the
      // Rust side refuses to dial without it, so it follows the stored token.
      const usesToken = token !== "" || (tokenPresent && !deletingToken);
      transport = {
        kind: "webSocket",
        url: url.trim(),
        tokenRef: usesToken
          ? (editingWs?.tokenRef ?? `zoder.backend.${trimmedId}.ws.token`)
          : null,
      };
    }

    const declaredPreset =
      kind === "stdio"
        ? editing
          ? (editing.preset ?? null)
          : (findBackendPreset(presetId)?.id ?? null)
        : null;
    onSubmit({
      profile: {
        id: trimmedId,
        name: trimmedName,
        transport,
        trustedHash: editing?.trustedHash ?? null,
        ...(declaredPreset ? { preset: declaredPreset } : {}),
      },
      credentials,
    });
  }

  const selectedPreset = findBackendPreset(presetId);
  const missingDependencies =
    selectedPreset !== undefined && probe.phase === "done"
      ? missingPresetDependencies(
          selectedPreset,
          Object.fromEntries(
            probe.probes.map((entry) => [entry.token, entry.available]),
          ),
        )
      : [];

  if (hidden) return null;

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="backend-form-title"
        className="app-dialog max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl p-6"
      >
        <h2 id="backend-form-title" className="text-lg font-semibold">
          {editing
            ? t("编辑后端“{name}”", { name: editing.name })
            : t("新增后端")}
        </h2>

        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="text-xs text-muted-foreground">
              {t("传输方式")}
            </span>
            <select
              aria-label={t("传输方式")}
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as "stdio" | "webSocket" | "terminal")
              }
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            >
              <option value="stdio">stdio</option>
              <option value="webSocket">WebSocket</option>
              {terminalBackendEnabled ? (
                <option value="terminal">{t("终端托管")}</option>
              ) : null}
            </select>
          </label>

          {creating && kind === "stdio" ? (
            <div className="space-y-2 rounded-md border border-border p-3">
              <label className="block">
                <span className="text-xs text-muted-foreground">
                  {t("从预设开始")}
                </span>
                <select
                  aria-label={t("从预设开始")}
                  value={presetId}
                  onChange={(event) => choosePreset(event.target.value)}
                  className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
                >
                  <option value="">{t("自定义")}</option>
                  {/* Labels are the products' own names and stay untranslated. */}
                  {BACKEND_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>

              {probe.phase === "running" ? (
                <p className="text-[11px] text-muted-foreground">
                  {t("正在检测依赖…")}
                </p>
              ) : null}
              {probe.phase === "failed" ? (
                <p className="text-[11px] text-muted-foreground">
                  {t("无法检测依赖")}
                </p>
              ) : null}

              {selectedPreset ? (
                <div className="space-y-1 text-[11px] text-muted-foreground">
                  <p>
                    {selectedPreset.verifiedVersion === USER_INSTALLED_VERSION
                      ? t("以你安装的版本为准")
                      : t("已验证版本：{version}", {
                          version: selectedPreset.verifiedVersion,
                        })}
                  </p>
                  {missingDependencies.length > 0 ? (
                    <p className="text-amber-700 dark:text-amber-300">
                      {t("缺少：{dependencies}。请先安装后再选择该预设。", {
                        dependencies: missingDependencies
                          .map((token) => PRESET_DEPENDENCY_LABELS[token])
                          .join(t("、")),
                      })}
                    </p>
                  ) : null}
                  {resolveFailed ? (
                    <>
                      <p role="alert" className="text-destructive">
                        {t(
                          "未能自动填入该预设的命令：请先安装它需要的组件，或手动填写命令与参数。",
                        )}
                      </p>
                      {/* The resolver names the reason (not found vs. shim
                          only); the sentence above is shared, so the raw text
                          is the diagnosis. It carries no path or env value. */}
                      {resolveDetail !== null ? (
                        <p>{t("诊断：{detail}", { detail: resolveDetail })}</p>
                      ) : null}
                    </>
                  ) : null}
                  <p>{authHintText(t, selectedPreset.authHint)}</p>
                  {/* FR-016 来源说明: where the preset's version pins come from. */}
                  <a
                    href={selectedPreset.sourceUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-sky-600 underline underline-offset-2 dark:text-sky-400"
                  >
                    {t("来源")}
                  </a>
                </div>
              ) : null}
            </div>
          ) : null}

          <label className="block">
            <span className="text-xs text-muted-foreground">{t("名称")}</span>
            <input
              aria-label={t("后端名称")}
              value={name}
              onChange={(event) => changeName(event.target.value)}
              placeholder="Claude Code"
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>

          <label className="block">
            <span className="text-xs text-muted-foreground">
              {t("后端 id")}
            </span>
            <input
              aria-label={t("后端 id")}
              value={id}
              disabled={editing !== undefined}
              onChange={(event) => {
                setIdEdited(true);
                setId(event.target.value);
              }}
              placeholder="claude-code"
              className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs disabled:opacity-60"
            />
            <span className="mt-1 block text-[11px] text-muted-foreground">
              {t(
                "只允许小写字母、数字、点、下划线和连字符，以字母或数字开头，不超过 64 个字符。",
              )}
            </span>
          </label>

          {kind === "stdio" || kind === "terminal" ? (
            <>
              {kind === "terminal" ? (
                <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-muted-foreground">
                  {t(
                    "终端托管后端没有结构化 ACP：将在可见终端中运行，不支持审批卡、能力探测与工具卡。",
                  )}
                </p>
              ) : null}
              <label className="block">
                <span className="text-xs text-muted-foreground">
                  {t("命令（绝对路径）")}
                </span>
                <input
                  aria-label={t("命令")}
                  value={command}
                  onChange={(event) => editCommand(event.target.value)}
                  placeholder="C:\\bin\\claude.exe"
                  className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
                />
              </label>
              <label className="block">
                <span className="text-xs text-muted-foreground">
                  {t("参数（每行一个）")}
                </span>
                <textarea
                  aria-label={t("参数")}
                  value={args}
                  onChange={(event) => editArgs(event.target.value)}
                  rows={3}
                  placeholder={"--acp\n--verbose"}
                  className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
                />
              </label>
              <label className="block">
                <span className="text-xs text-muted-foreground">
                  {t("工作目录（可选）")}
                </span>
                <input
                  aria-label={t("工作目录")}
                  value={cwd}
                  onChange={(event) => setCwd(event.target.value)}
                  placeholder="D:\\work"
                  className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
                />
              </label>

              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="text-xs font-medium">{t("环境变量")}</p>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "这里只保存变量名；变量值保存在系统凭据库，保存后无法再读回。",
                  )}
                </p>
                {envRows.map((row, index) => (
                  <div key={row.key} className="flex items-center gap-2">
                    <input
                      aria-label={t("环境变量名")}
                      value={row.name}
                      onChange={(event) =>
                        updateEnvRow(row.key, { name: event.target.value })
                      }
                      placeholder="ANTHROPIC_API_KEY"
                      className="min-w-0 flex-1 rounded-md border border-input bg-background p-1.5 font-mono text-xs"
                    />
                    <input
                      aria-label={t("环境变量的值")}
                      type="password"
                      autoComplete="off"
                      value={row.value}
                      onChange={(event) =>
                        updateEnvRow(row.key, { value: event.target.value })
                      }
                      placeholder={
                        presence[row.name] === true
                          ? t("已保存")
                          : t("未保存")
                      }
                      className="min-w-0 flex-1 rounded-md border border-input bg-background p-1.5 font-mono text-xs"
                    />
                    <button
                      type="button"
                      aria-label={t("移除环境变量 {name}", {
                        name: row.name || index + 1,
                      })}
                      title={t("移除")}
                      onClick={() => removeEnvRow(row.key)}
                      className="rounded p-1 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={addEnvRow}
                  className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-3 w-3" />
                  {t("添加环境变量")}
                </button>
              </div>
            </>
          ) : (
            <>
              <label className="block">
                <span className="text-xs text-muted-foreground">
                  {t("地址（ws:// 或 wss://）")}
                </span>
                <input
                  aria-label={t("地址")}
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="wss://agent.example.com/acp"
                  className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
                />
              </label>
              <div className="space-y-1">
                <label className="block">
                  <span className="text-xs text-muted-foreground">
                    {t("token（可选，只保存在系统凭据库）")}
                  </span>
                  <input
                    aria-label={t("token")}
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(event) => {
                      const next = event.target.value;
                      setToken(next);
                      // A typed token supersedes an earlier 删除 token: the save
                      // then writes the new value instead of clearing the account.
                      if (next !== "") setTokenCleared(false);
                    }}
                    className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
                  />
                </label>
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span>
                    {deletingToken
                      ? t("已标记删除 token")
                      : tokenPresent
                        ? t("已保存 token")
                        : t("未保存 token")}
                  </span>
                  {/* A typed token supersedes the delete action: the save writes
                      the new value, so hiding the button keeps it from looking
                      like it would clear what the field is about to set. */}
                  {tokenPresent && !deletingToken && token === "" ? (
                    <button
                      type="button"
                      onClick={() => setTokenCleared(true)}
                      className="rounded-md border border-border px-2 py-0.5 text-xs hover:text-destructive"
                    >
                      {t("删除 token")}
                    </button>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </div>

        {problems.length > 0 ? (
          <div className="mt-3 text-xs text-destructive">
            <p className="font-medium">{t("检查未通过：")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-4">
              {problems.map((problem, index) => (
                <li key={`${index}-${problem}`}>
                  {localizeBackendMessage(problem, t)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {localError ?? error ? (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {t("后端操作失败：{message}", {
              message: localizeBackendMessage(localError ?? error ?? "", t),
            })}
          </p>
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
            onClick={submit}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {saving ? t("保存中…") : t("保存")}
          </button>
        </div>
      </section>
    </div>
  );
}

type TestState =
  | { phase: "running" }
  | { phase: "unconfirmed" }
  | { phase: "done"; view: BackendTestView }
  | { phase: "failed"; message: string };

/**
 * The backend list (FR-013): the built-in backend first, then every configured
 * profile with the active marker, activate/test/edit/delete, inline test results
 * with an expandable, copyable error detail, and the restore entry.
 *
 * A live test only runs for a confirmed profile (Rust rule); an unconfirmed one
 * gets a hint instead of a probe. Editing a stdio profile whose command did not
 * change saves without a second confirmation, so a rename never spawns a probe.
 */
export function BackendSettings(): ReactElement {
  const t = useT();
  const remoteWorkspaceEnabled = useFeature("RemoteWorkspace");
  const multiBackendEnabled = useFeature("MultiBackend");
  const openDiscoveryWizard = useAppStore(
    (state) => state.openDiscoveryWizard,
  );
  const status = useAppStore((state) => state.status);
  const workspace = useAppStore((state) => state.workspace);
  const [list, setList] = useState<BackendListView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<{ editing?: BackendProfile } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formProblems, setFormProblems] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [trust, setTrust] = useState<{
    profile: BackendProfile;
    credentials: PendingCredentials;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    void listBackends()
      .then((next) => {
        if (!cancelled) setList(next);
      })
      .catch((loadFailure: unknown) => {
        logError("backend-list", loadFailure);
        if (!cancelled) setLoadError(errorMessage(loadFailure));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  /** `backends.json` is the source of truth, so every mutation re-reads it. */
  const refresh = useCallback(() => {
    setReload((token) => token + 1);
  }, []);

  const activeId = list?.activeId ?? BUNDLED_BACKEND_ID;
  const profiles = list?.profiles ?? [];
  // The bundled goose backend comes back in the same list flagged `builtin:`;
  // its own card is rendered apart from the editable user profiles.
  const builtinProfile = profiles.find(isBuiltinBackend);
  const builtinId = builtinProfile?.id ?? BUNDLED_BACKEND_ID;
  const builtinLabel = builtinProfile
    ? backendLabel(builtinProfile, t)
    : t("goose（内置）");
  const userProfiles = profiles.filter((profile) => !isBuiltinBackend(profile));

  /** A result belongs to the target it was probed against; a save or a delete
   *  makes it stale, and a stale 连接正常 is exactly what a transport change
   *  must not keep showing. */
  function forgetTest(id: string) {
    setTests((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  /** FR-009: switching while a reply streams needs an explicit confirmation. */
  function confirmStreamingSwitch(): boolean {
    if (status !== "streaming") return true;
    return window.confirm(
      t("当前正在生成回复，切换后端会中断它；确定继续吗？"),
    );
  }

  async function activate(id: string) {
    const profile = profiles.find((item) => item.id === id);
    if (profile?.transport.kind === "terminal") {
      if (!workspace) {
        setError(t("请先选择工作区再启动终端托管后端"));
        return;
      }
      setBusy(id);
      setError(null);
      try {
        await invoke("terminal_backend_start_saved", {
          backendId: id,
          workspace,
        });
        setError(null);
      } catch (startError) {
        logError("terminal-backend-start", startError);
        setError(errorMessage(startError));
      } finally {
        setBusy(null);
      }
      return;
    }
    if (!confirmStreamingSwitch()) return;
    setBusy(id);
    setError(null);
    try {
      await selectBackend(id);
      refresh();
    } catch (selectError) {
      logError("backend-select", selectError);
      setError(errorMessage(selectError));
    } finally {
      setBusy(null);
    }
  }

  async function makeDefault(id: string) {
    setBusy(id);
    setError(null);
    try {
      await setDefaultBackend(id);
      refresh();
    } catch (defaultError) {
      logError("backend-default", defaultError);
      setError(errorMessage(defaultError));
    } finally {
      setBusy(null);
    }
  }

  async function remove(profile: BackendProfile) {
    if (!window.confirm(t("删除后端“{name}”？", { name: profile.name }))) {
      return;
    }
    setBusy(profile.id);
    setError(null);
    try {
      await deleteBackend(profile.id);
      forgetTest(profile.id);
      refresh();
    } catch (deleteError) {
      logError("backend-delete", deleteError);
      setError(errorMessage(deleteError));
    } finally {
      setBusy(null);
    }
  }

  async function runTest(profile: BackendProfile) {
    // Rust only probes a confirmed profile; asking without one would just be a
    // static check dressed up as a test.
    if (!profile.trustedHash) {
      setTests((current) => ({
        ...current,
        [profile.id]: { phase: "unconfirmed" },
      }));
      return;
    }
    setTests((current) => ({ ...current, [profile.id]: { phase: "running" } }));
    try {
      const view = await testBackend(profile);
      setTests((current) => ({
        ...current,
        [profile.id]: { phase: "done", view },
      }));
    } catch (testError) {
      logError("backend-test", testError);
      setTests((current) => ({
        ...current,
        [profile.id]: { phase: "failed", message: errorMessage(testError) },
      }));
    }
  }

  async function cancelTest() {
    try {
      await cancelBackendTest();
    } catch (cancelError) {
      logError("backend-test-cancel", cancelError);
    }
  }

  async function copyProblems(id: string, view: BackendTestView) {
    // The probe's own output is filtered on the way out, exactly like the render
    // path: the clipboard leaves the app, so nothing may be copied merely
    // because a backend command already looked at it (NFR-005). An emptied
    // payload falls back to the same sentence the banner uses instead of
    // silently leaving the user with an empty clipboard.
    const redacted = redactErrorDetails(
      [...view.problems, view.reason ?? ""]
        .filter((line) => line !== "")
        .join("\n"),
    );
    const text =
      redacted === ""
        ? t("发生了未知错误。")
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

  function openNew() {
    setForm({});
    setFormProblems([]);
    setFormError(null);
  }

  function openEdit(profile: BackendProfile) {
    setForm({ editing: profile });
    setFormProblems([]);
    setFormError(null);
  }

  async function submitDraft(draft: BackendDraft) {
    setSaving(true);
    setFormError(null);
    setFormProblems([]);
    try {
      // On add a repeated id silently replaces the stored profile; name the id
      // and let the user call it off. An edit keeps its own id, so it never asks.
      if (
        !form?.editing &&
        userProfiles.some((profile) => profile.id === draft.profile.id) &&
        !window.confirm(
          t("后端 id“{id}”已存在，保存会覆盖该后端；确定继续吗？", {
            id: draft.profile.id,
          }),
        )
      ) {
        return;
      }
      if (
        draft.profile.transport.kind === "stdio" ||
        draft.profile.transport.kind === "terminal"
      ) {
        // Ruling 3: always the static check (`trustedHash: null`), never a live
        // probe, so saving cannot spawn a command the user has not confirmed.
        const check = await testBackend({
          ...draft.profile,
          trustedHash: null,
        });
        if (!check.ok) {
          setFormProblems(check.problems);
          return;
        }
        if (draft.profile.trustedHash !== check.hash) {
          setTrust({ profile: draft.profile, credentials: draft.credentials });
          return;
        }
      }
      // Profile first, then credentials — the same order the trust path follows.
      // A rejected save then leaves nothing in the vault under an id that never
      // reached backends.json; a credential failure afterwards is reported
      // without rolling the saved profile back.
      await saveBackend(draft.profile);
      setForm(null);
      forgetTest(draft.profile.id);
      refresh();
      try {
        await applyCredentials(draft.profile.id, draft.credentials);
      } catch (credentialError) {
        logError("backend-credentials", credentialError);
        setError(errorMessage(credentialError));
      }
    } catch (saveError) {
      logError("backend-save", saveError);
      setFormError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  /**
   * The dialog already saved the profile with the new fingerprint; the
   * credential writes that came with the form follow it, and a failure there is
   * reported without hiding the saved profile.
   */
  async function onTrusted() {
    const pending = trust;
    setTrust(null);
    if (!pending) return;
    try {
      await applyCredentials(pending.profile.id, pending.credentials);
      setForm(null);
      forgetTest(pending.profile.id);
      refresh();
    } catch (credentialError) {
      logError("backend-credentials", credentialError);
      setError(errorMessage(credentialError));
      setForm(null);
      forgetTest(pending.profile.id);
      refresh();
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Server className="h-4 w-4 text-muted-foreground" />
            {t("外部 ACP 后端")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "外部后端以你的身份运行；保存命令前需要确认，环境变量值与 token 只保存在系统凭据库。",
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={openNew}
          className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("新增后端")}
        </button>
      </div>

      {loadError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("后端操作失败：{message}", {
            message: localizeBackendMessage(loadError, t),
          })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t("后端操作失败：{message}", {
            message: localizeBackendMessage(error, t),
          })}
        </p>
      ) : null}

      {!list && !loaded ? (
        <p className="text-xs text-muted-foreground">{t("正在加载…")}</p>
      ) : null}

      <ul className="space-y-2">
        <li className="rounded-md border border-border bg-background/60 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {builtinLabel}
                <span className="rounded border border-border px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                  {t("预装")}
                </span>
                {activeId === builtinId ? (
                  <span className="rounded border border-emerald-500/40 px-1.5 py-0.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                    {t("活动中")}
                  </span>
                ) : null}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {t("随 Zoder 一起提供的本地后端，无需确认。")}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
              {activeId !== builtinId ? (
                <>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void activate(builtinId)}
                    className="rounded-md border border-border px-2 py-0.5 text-xs disabled:opacity-50"
                  >
                    {t("切换到内置 goose")}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void makeDefault(builtinId)}
                    className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground disabled:opacity-50"
                  >
                    {t("设为默认后端")}
                  </button>
                </>
              ) : null}
              {multiBackendEnabled ? (
                <button
                  type="button"
                  onClick={() => openDiscoveryWizard()}
                  className="rounded-md border border-border px-2 py-0.5 text-xs"
                >
                  {t("运行发现向导")}
                </button>
              ) : null}
            </div>
          </div>
        </li>

        {userProfiles.map((profile) => {
          const active = profile.id === activeId;
          const test = tests[profile.id];
          const isSsh = profile.transport.kind === "ssh";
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
                      {transportLabel(profile.transport)}
                    </span>
                    {active ? (
                      <span className="rounded border border-emerald-500/40 px-1.5 py-0.5 text-[11px] font-normal text-emerald-600 dark:text-emerald-400">
                        {t("活动中")}
                      </span>
                    ) : null}
                  </p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {targetSummary(profile.transport)}
                  </p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {profile.id}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                  {isSsh ? null : active ? null : (
                    <button
                      type="button"
                      aria-label={t("启用 {name}", { name: profile.name })}
                      disabled={busy !== null}
                      onClick={() => void activate(profile.id)}
                      className="rounded-md border border-border px-2 py-0.5 text-xs disabled:opacity-50"
                    >
                      {t("启用")}
                    </button>
                  )}
                  {isSsh ? null : (
                    <button
                      type="button"
                      aria-label={t("将 {name} 设为默认后端", { name: profile.name })}
                      disabled={busy !== null || active}
                      onClick={() => void makeDefault(profile.id)}
                      className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground disabled:opacity-50"
                    >
                      {t("设为默认后端")}
                    </button>
                  )}
                  {isSsh ? null : (
                    <button
                      type="button"
                      aria-label={t("测试 {name} 的连接", {
                        name: profile.name,
                      })}
                      disabled={busy !== null || test?.phase === "running"}
                      onClick={() => void runTest(profile)}
                      className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      {test?.phase === "running"
                        ? t("测试中…")
                        : t("测试连接")}
                    </button>
                  )}
                  {test?.phase === "running" ? (
                    <button
                      type="button"
                      onClick={() => void cancelTest()}
                      className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                    >
                      {t("取消")}
                    </button>
                  ) : null}
                  {isSsh ? null : (
                    <button
                      type="button"
                      aria-label={t("编辑 {name}", { name: profile.name })}
                      title={t("编辑")}
                      disabled={busy !== null}
                      onClick={() => openEdit(profile)}
                      className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={t("删除 {name}", { name: profile.name })}
                    title={t("删除")}
                    disabled={busy !== null}
                    onClick={() => void remove(profile)}
                    className="rounded p-1 text-muted-foreground hover:text-destructive disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {isSsh ? (
                <p className="text-xs text-muted-foreground">
                  {remoteWorkspaceEnabled
                    ? t("SSH 后端在这里只作展示；请在「远程工作区」中编辑、连接与断开。")
                    : t(
                        "SSH 后端暂不支持在此编辑；SSH 配置会随远程工作区功能提供。",
                      )}
                </p>
              ) : null}

              {test?.phase === "unconfirmed" ? (
                <p className="text-xs text-muted-foreground">
                  {t("这条命令还没有确认；保存并确认后才能测试连接。")}
                </p>
              ) : null}

              {test?.phase === "running" ? (
                <p className="text-xs text-muted-foreground">
                  {t("正在测试连接…")}
                </p>
              ) : null}

              {test?.phase === "failed" ? (
                <p role="alert" className="text-xs text-destructive">
                  {t("后端操作失败：{message}", {
                    message: localizeBackendMessage(test.message, t),
                  })}
                </p>
              ) : null}

              {test?.phase === "done" ? (
                <ConnectionTestResult
                  view={test.view}
                  copied={copied === profile.id}
                  onCopy={() => void copyProblems(profile.id, test.view)}
                  showLive
                />
              ) : null}
            </li>
          );
        })}
      </ul>

      {userProfiles.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("还没有添加外部后端。")}
        </p>
      ) : null}

      {form ? (
        <BackendFormDialog
          editing={form.editing}
          hidden={trust !== null}
          saving={saving}
          problems={formProblems}
          error={formError}
          onCancel={() => {
            setForm(null);
            setFormProblems([]);
            setFormError(null);
          }}
          onSubmit={(draft) => void submitDraft(draft)}
        />
      ) : null}

      {trust ? (
        <BackendTrustDialog
          profile={trust.profile}
          onCancel={() => setTrust(null)}
          onConfirmed={() => void onTrusted()}
        />
      ) : null}
    </div>
  );
}
