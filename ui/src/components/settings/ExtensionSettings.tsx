import { useEffect, useState } from "react";
import { Plus, Puzzle, RefreshCw, Search, Trash2, X } from "lucide-react";
import { useCapability } from "../../backendCapabilities";
import { useAppStore } from "../../state/store";
import { useLanguage, useT } from "../../i18n";
import {
  extensionKindLabel,
  extensionName,
  isOfficialExtension,
  localizedExtensionDescription,
  splitCommandLine,
  type ExtensionEntry,
  type GooseExtension,
} from "../../extensions";
import {
  hydrateInstallSources,
  installSourceFor,
  recordInstallSource,
  removeInstallSource,
} from "../../installSources";
import { UnsupportedNotice } from "../UnsupportedNotice";

interface PairDraft {
  name: string;
  value: string;
}

interface AddDraft {
  name: string;
  transport: "stdio" | "http";
  description: string;
  command: string;
  url: string;
  timeout: string;
  pairs: PairDraft[];
}

function emptyAddDraft(): AddDraft {
  return {
    name: "",
    transport: "stdio",
    description: "",
    command: "",
    url: "",
    timeout: "300",
    pairs: [{ name: "", value: "" }],
  };
}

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
  const disabled = useCapability("extensions") === "off";

  const [entries, setEntries] = useState<ExtensionEntry[]>([]);
  const [available, setAvailable] = useState<ExtensionEntry[]>([]);
  const [query, setQuery] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<AddDraft | null>(null);
  const [adding, setAdding] = useState(false);
  const [, setSourcesReady] = useState(false);

  useEffect(() => {
    void hydrateInstallSources().then(() => setSourcesReady(true));
  }, []);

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
    if (disabled) return;
    void refresh();
  }, [disabled]);

  async function toggle(
    entry: ExtensionEntry,
    fromAvailable: boolean,
    enabled: boolean,
    index: number,
  ) {
    const key = entryKey(entry, index);
    setBusyKey(key);
    setError(null);
    setMessage(null);
    try {
      if (fromAvailable) {
        if (enabled) {
          await addExtension(entry.extension, true);
          recordInstallSource(
            "extensions",
            extensionName(entry.extension),
            entry.extension,
            "available",
          );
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
      removeInstallSource("extensions", name);
      setMessage(t("已移除扩展“{name}”", { name }));
      await refresh();
    } catch (removeError) {
      setError(errorMessage(removeError));
    }
  }

  function updatePair(index: number, patch: Partial<PairDraft>) {
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            pairs: previous.pairs.map((pair, current) =>
              current === index ? { ...pair, ...patch } : pair,
            ),
          }
        : previous,
    );
  }

  function removePair(index: number) {
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            pairs: previous.pairs.filter((_, current) => current !== index),
          }
        : previous,
    );
  }

  async function submitAdd() {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      setError(t("扩展名称不能为空"));
      return;
    }
    if (draft.transport === "stdio" && !draft.command.trim()) {
      setError(t("命令不能为空"));
      return;
    }
    if (draft.transport === "http" && !draft.url.trim()) {
      setError(t("HTTP 地址不能为空"));
      return;
    }
    const timeoutValue = draft.timeout.trim();
    const timeout = timeoutValue ? Number(timeoutValue) : undefined;
    if (
      timeout !== undefined &&
      (!Number.isFinite(timeout) || timeout <= 0)
    ) {
      setError(t("超时必须为正整数"));
      return;
    }
    const pairs = draft.pairs
      .map((pair) => ({ name: pair.name.trim(), value: pair.value }))
      .filter((pair) => pair.name);

    let extension: GooseExtension;
    if (draft.transport === "stdio") {
      const [command, ...args] = splitCommandLine(draft.command.trim());
      extension = {
        type: "mcp",
        server: { name, command, args, env: pairs },
        description: draft.description.trim() || undefined,
        timeout,
      };
    } else {
      extension = {
        type: "mcp",
        server: {
          type: "http",
          name,
          url: draft.url.trim(),
          headers: pairs,
        },
        description: draft.description.trim() || undefined,
        timeout,
      };
    }

    setAdding(true);
    setError(null);
    setMessage(null);
    try {
      const confirmation =
        draft.transport === "stdio"
          ? t("添加扩展会在本机启动命令：{command}。继续吗？", {
              command: draft.command.trim(),
            })
          : t("添加扩展会连接远程地址：{url}。继续吗？", {
              url: draft.url.trim(),
            });
      if (!window.confirm(confirmation)) {
        return;
      }
      await addExtension(extension, true);
      recordInstallSource("extensions", name, extension, "custom");
      setDraft(null);
      setMessage(t("已添加扩展“{name}”", { name }));
      await refresh();
    } catch (addError) {
      setError(errorMessage(addError));
    } finally {
      setAdding(false);
    }
  }

  if (disabled) {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Puzzle className="h-4 w-4 text-muted-foreground" />
            {t("扩展")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("官方扩展只能启用或停用；自行添加的扩展可以移除。")}
          </p>
        </div>
        <UnsupportedNotice capability="extensions" />
      </div>
    );
  }

  if (draft) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Plus className="h-4 w-4 text-muted-foreground" />
            {t("添加自定义扩展")}
          </h3>
          <button
            type="button"
            aria-label={t("关闭")}
            title={t("关闭")}
            onClick={() => {
              setDraft(null);
              setError(null);
            }}
            className="rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm">
            <span>{t("扩展名称")}</span>
            <input
              aria-label={t("扩展名称")}
              value={draft.name}
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
              placeholder={t("输入扩展名称…")}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("类型")}</span>
            <select
              aria-label={t("类型")}
              value={draft.transport}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  transport: event.target.value as "stdio" | "http",
                })
              }
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            >
              <option value="stdio">STDIO</option>
              <option value="http">STREAMABLE HTTP</option>
            </select>
          </label>
        </div>

        <label className="block text-sm">
          <span>{t("描述")}</span>
          <input
            aria-label={t("扩展描述")}
            value={draft.description}
            onChange={(event) =>
              setDraft({ ...draft, description: event.target.value })
            }
            placeholder={t("可选描述…")}
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>

        {draft.transport === "stdio" ? (
          <label className="block text-sm">
            <span>{t("命令")}</span>
            <input
              aria-label={t("命令")}
              value={draft.command}
              onChange={(event) =>
                setDraft({ ...draft, command: event.target.value })
              }
              placeholder={t("例如：npx -y @modelcontextprotocol/my-extension")}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
            />
          </label>
        ) : (
          <label className="block text-sm">
            <span>{t("HTTP 地址")}</span>
            <input
              aria-label={t("HTTP 地址")}
              value={draft.url}
              onChange={(event) =>
                setDraft({ ...draft, url: event.target.value })
              }
              placeholder="https://example.com/mcp"
              className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
            />
          </label>
        )}

        <label className="block text-sm">
          <span>{t("超时")}</span>
          <input
            aria-label={t("超时")}
            value={draft.timeout}
            onChange={(event) =>
              setDraft({ ...draft, timeout: event.target.value })
            }
            inputMode="numeric"
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>

        <div className="space-y-2 rounded-md border border-border bg-background/60 p-3">
          <p className="text-sm font-medium">
            {draft.transport === "stdio" ? t("环境变量") : t("请求头")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("添加键值对；填写名称和值后自动保存。")}
          </p>
          {draft.pairs.map((pair, index) => (
            <div key={index} className="flex gap-2">
              <input
                aria-label={t("键 {index}", { index: index + 1 })}
                value={pair.name}
                onChange={(event) =>
                  updatePair(index, { name: event.target.value })
                }
                placeholder={t("变量名")}
                className="w-full rounded-md border border-input bg-background p-2 text-sm"
              />
              <input
                aria-label={t("值 {index}", { index: index + 1 })}
                value={pair.value}
                onChange={(event) =>
                  updatePair(index, { value: event.target.value })
                }
                placeholder={t("值")}
                className="w-full rounded-md border border-input bg-background p-2 text-sm"
              />
              <button
                type="button"
                aria-label={t("删除键值对 {index}", { index: index + 1 })}
                onClick={() => removePair(index)}
                className="shrink-0 rounded-md border border-border px-2 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setDraft({
                ...draft,
                pairs: [...draft.pairs, { name: "", value: "" }],
              })
            }
            className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
          >
            <Plus className="h-4 w-4" />
            {t("添加")}
          </button>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setDraft(null);
              setError(null);
            }}
            className="rounded-md border border-border px-4 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void submitAdd()}
            disabled={adding}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {t("添加扩展")}
          </button>
        </div>
      </div>
    );
  }

  const needle = query.trim().toLowerCase();
  const matchesQuery = (entry: ExtensionEntry) => {
    if (!needle) return true;
    const name = extensionName(entry.extension).toLowerCase();
    const description = (
      localizedExtensionDescription(entry.extension, language) ??
      entry.extension.description ??
      ""
    ).toLowerCase();
    return name.includes(needle) || description.includes(needle);
  };
  const officialEnabled = entries.filter(
    (entry) => isOfficialExtension(entry) && entry.enabled && matchesQuery(entry),
  );
  const officialDisabled = entries.filter(
    (entry) =>
      isOfficialExtension(entry) && !entry.enabled && matchesQuery(entry),
  );
  const availableEntries = [
    ...officialDisabled.map((entry) => ({ entry, fromAvailable: false })),
    ...available
      .filter(matchesQuery)
      .map((entry) => ({ entry, fromAvailable: true })),
  ];
  const userAdded = entries.filter(
    (entry) => !isOfficialExtension(entry) && matchesQuery(entry),
  );

  function renderEntry(
    entry: ExtensionEntry,
    index: number,
    options: { fromAvailable: boolean; deletable: boolean },
  ) {
    const name = extensionName(entry.extension);
    const key = entryKey(entry, index);
    const source = installSourceFor("extensions", name);
    return (
      <li
        key={key}
        className="flex items-start justify-between gap-3 rounded-lg border border-border bg-background/60 px-3 py-2.5"
      >
        <label className="flex min-w-0 items-start gap-2">
          <input
            type="checkbox"
            aria-label={t("启用 {name}", { name })}
            checked={entry.enabled}
            disabled={busyKey === key}
            onChange={(event) =>
              void toggle(entry, options.fromAvailable, event.target.checked, index)
            }
            className="mt-0.5"
          />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{name}</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {t(extensionKindLabel(entry.extension.type))}
              </span>
              {source ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {t(source.source === "custom" ? "自定义" : "可用")}
                </span>
              ) : null}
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
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setDraft(emptyAddDraft());
              setError(null);
              setMessage(null);
            }}
            className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
          >
            <Plus className="h-4 w-4" />
            {t("添加扩展")}
          </button>
          <button
            type="button"
            aria-label={t("刷新扩展")}
            title={t("刷新")}
            onClick={() => void refresh()}
            disabled={loading}
            className="rounded-md border border-border p-1.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索扩展…")}
          aria-label={t("搜索扩展…")}
          className="w-full rounded-md border border-input bg-background py-1.5 pl-7 pr-2 text-sm"
        />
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
