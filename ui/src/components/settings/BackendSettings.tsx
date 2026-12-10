import { useEffect, useState, type ReactElement } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../i18n";
import { logError } from "../../log";
import {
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
  const [test, setTest] = useState<BackendTestView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Keyed on the profile content, not its object identity: a caller that rebuilds
  // the profile on every render must not retrigger the check (which would loop
  // through this component's own setState).
  const profileKey = JSON.stringify(profile);

  useEffect(() => {
    let cancelled = false;
    setTest(null);
    setError(null);
    setSaving(false);
    void invoke<BackendTestView>("backend_test", { profile })
      .then((next) => {
        if (!cancelled) setTest(next);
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
    if (!test || !test.ok) return;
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

  const rows = describeBackendTarget(profile.transport, test?.resolved).rows;
  const canConfirm = test !== null && test.ok && !saving && error === null;

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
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
