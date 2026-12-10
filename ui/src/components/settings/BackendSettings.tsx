import { useEffect, useRef, useState, type ReactElement } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../i18n";
import { logError } from "../../log";
import {
  backendProfileKey,
  describeBackendTarget,
  shortFingerprint,
  type BackendListView,
  type BackendProfile,
  type BackendTestView,
} from "../../backendProfiles";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  // Keyed on the profile content, deterministically: a caller that rebuilds the
  // profile on every render must not retrigger the check (which would loop
  // through this component's own setState), and an equivalent profile with
  // reordered fields must not either (a second live probe for a confirmed one).
  const profileKey = backendProfileKey(profile);
  const test =
    checked !== null && checked.key === profileKey ? checked.view : null;

  // Focusable section + focus on mount, so Escape reaches the handler below even
  // when nothing inside the dialog has been clicked yet.
  useEffect(() => {
    dialogRef.current?.focus();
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
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) onCancel();
        }}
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
              "内置后端不需要确认：它随 Zoder 一起提供，不会运行外部命令。",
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
                <li key={`${index}-${problem}`}>{problem}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {test?.reason ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {t("原因：{reason}", { reason: test.reason })}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {t("后端操作失败：{message}", { message: error })}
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
