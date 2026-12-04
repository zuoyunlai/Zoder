import { useEffect, useState } from "react";
import { Puzzle, RefreshCw, Trash2 } from "lucide-react";
import { useAppStore } from "../../state/store";
import { useLanguage, useT } from "../../i18n";
import {
  extensionKindLabel,
  extensionName,
  isOfficialExtension,
  localizedExtensionDescription,
  type ExtensionEntry,
} from "../../extensions";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function entryKey(entry: ExtensionEntry, index: number): string {
  return entry.configKey ?? `${entry.extension.type}-${extensionName(entry.extension)}-${index}`;
}

export function ExtensionSettings() {
  const t = useT();
  const language = useLanguage();
  const listExtensions = useAppStore((state) => state.listExtensions);
  const setExtensionEnabled = useAppStore((state) => state.setExtensionEnabled);
  const addExtension = useAppStore((state) => state.addExtension);
  const removeExtension = useAppStore((state) => state.removeExtension);

  const [entries, setEntries] = useState<ExtensionEntry[]>([]);
  const [available, setAvailable] = useState<ExtensionEntry[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      const result = await listExtensions();
      setEntries(result.extensions);
      setAvailable(result.available);
      setWarnings(result.warnings);
      setError(null);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function toggle(
    entry: ExtensionEntry,
    fromAvailable: boolean,
    enabled: boolean,
  ) {
    const key = entryKey(entry, -1);
    setBusyKey(key);
    setError(null);
    setMessage(null);
    try {
      if (fromAvailable) {
        if (enabled) {
          await addExtension(entry.extension, true);
        }
      } else if (entry.configKey) {
        await setExtensionEnabled(entry.configKey, enabled);
      }
      await refresh();
    } catch (toggleError) {
      setError(errorMessage(toggleError));
    } finally {
      setBusyKey(null);
    }
  }

  async function remove(entry: ExtensionEntry) {
    if (!entry.configKey) return;
    const name = extensionName(entry.extension);
    if (!window.confirm(t("移除扩展“{name}”？", { name }))) return;
    setError(null);
    try {
      await removeExtension(entry.configKey);
      setMessage(t("已移除扩展“{name}”", { name }));
      await refresh();
    } catch (removeError) {
      setError(errorMessage(removeError));
    }
  }

  const officialEnabled = entries.filter(
    (entry) => isOfficialExtension(entry) && entry.enabled,
  );
  const officialDisabled = entries.filter(
    (entry) => isOfficialExtension(entry) && !entry.enabled,
  );
  const availableEntries = [
    ...officialDisabled.map((entry) => ({ entry, fromAvailable: false })),
    ...available.map((entry) => ({ entry, fromAvailable: true })),
  ];
  const userAdded = entries.filter((entry) => !isOfficialExtension(entry));

  function renderEntry(
    entry: ExtensionEntry,
    index: number,
    options: { fromAvailable: boolean; deletable: boolean },
  ) {
    const name = extensionName(entry.extension);
    const key = entryKey(entry, index);
    return (
      <li
        key={key}
        className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
      >
        <label className="flex min-w-0 items-start gap-2">
          <input
            type="checkbox"
            aria-label={t("启用 {name}", { name })}
            checked={entry.enabled}
            disabled={busyKey === key}
            onChange={(event) =>
              void toggle(entry, options.fromAvailable, event.target.checked)
            }
            className="mt-0.5"
          />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{name}</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {t(extensionKindLabel(entry.extension.type))}
              </span>
            </span>
            {localizedExtensionDescription(entry.extension, language) ? (
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {localizedExtensionDescription(entry.extension, language)}
              </span>
            ) : null}
          </span>
        </label>
        {options.deletable && entry.configKey ? (
          <button
            type="button"
            aria-label={t("移除 {name}", { name })}
            title={t("移除")}
            onClick={() => void remove(entry)}
            className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-destructive"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        ) : null}
      </li>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Puzzle className="h-4 w-4 text-muted-foreground" />
            {t("扩展")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("官方扩展只能启用或停用；自行添加的扩展可以移除。")}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("刷新扩展")}
          title={t("刷新")}
          onClick={() => void refresh()}
          disabled={loading}
          className="shrink-0 rounded-md border border-border p-1.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {warnings.length > 0 ? (
        <div
          role="status"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
        >
          {warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : (
        <div className="space-y-5">
          <section>
            <h4 className="mb-2 text-xs font-medium text-muted-foreground">
              {t("默认扩展（{count}）", { count: officialEnabled.length })}
            </h4>
            {officialEnabled.length ? (
              <ul className="space-y-2">
                {officialEnabled.map((entry, index) =>
                  renderEntry(entry, index, {
                    fromAvailable: false,
                    deletable: false,
                  }),
                )}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">{t("没有已启用的默认扩展。")}</p>
            )}
          </section>

          <section>
            <h4 className="mb-2 text-xs font-medium text-muted-foreground">
              {t("可用扩展（{count}）", { count: availableEntries.length })}
            </h4>
            {availableEntries.length ? (
              <ul className="space-y-2">
                {availableEntries.map(({ entry, fromAvailable }, index) =>
                  renderEntry(entry, index, {
                    fromAvailable,
                    deletable: false,
                  }),
                )}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">{t("没有可用的扩展。")}</p>
            )}
          </section>

          {userAdded.length ? (
            <section>
              <h4 className="mb-2 text-xs font-medium text-muted-foreground">
                {t("自行添加（{count}）", { count: userAdded.length })}
              </h4>
              <ul className="space-y-2">
                {userAdded.map((entry, index) =>
                  renderEntry(entry, index, {
                    fromAvailable: false,
                    deletable: true,
                  }),
                )}
              </ul>
            </section>
          ) : null}
        </div>
      )}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="text-sm text-muted-foreground">{message}</p>
      ) : null}
    </div>
  );
}
