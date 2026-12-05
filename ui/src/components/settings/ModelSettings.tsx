import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Cpu, Pencil, Plus, Trash2 } from "lucide-react";
import { useT } from "../../i18n";

interface ModelEntry {
  name: string;
  context_limit?: number | null;
}

interface ProviderSummary {
  id: string;
  displayName: string;
  baseUrl: string;
  apiKeyEnv: string;
  keyAccount: string;
  builtin: boolean;
  hasKey: boolean;
  models: ModelEntry[];
  timeoutSeconds?: number | null;
  maxRetries?: number | null;
  initialRetryIntervalMs?: number | null;
  maxRetryIntervalMs?: number | null;
}

interface DraftModel {
  name: string;
  contextLimit: string;
}

interface Draft {
  id: string;
  displayName: string;
  baseUrl: string;
  apiKeyEnv: string;
  models: DraftModel[];
  timeout: string;
  retries: string;
  initialInterval: string;
  maxInterval: string;
}

function emptyDraft(): Draft {
  return {
    id: "",
    displayName: "",
    baseUrl: "https://",
    apiKeyEnv: "",
    models: [{ name: "", contextLimit: "" }],
    timeout: "600",
    retries: "3",
    initialInterval: "1000",
    maxInterval: "30000",
  };
}

function draftFrom(provider: ProviderSummary): Draft {
  return {
    id: provider.id,
    displayName: provider.displayName,
    baseUrl: provider.baseUrl,
    apiKeyEnv: provider.apiKeyEnv,
    models: provider.models.map((model) => ({
      name: model.name,
      contextLimit: model.context_limit
        ? String(model.context_limit)
        : "",
    })),
    timeout: provider.timeoutSeconds ? String(provider.timeoutSeconds) : "",
    retries: provider.maxRetries ? String(provider.maxRetries) : "",
    initialInterval: provider.initialRetryIntervalMs
      ? String(provider.initialRetryIntervalMs)
      : "",
    maxInterval: provider.maxRetryIntervalMs
      ? String(provider.maxRetryIntervalMs)
      : "",
  };
}

export function ModelSettings() {
  const t = useT();
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    originalId: string | null;
    draft: Draft;
    hasKey: boolean;
  } | null>(null);
  const [keyInput, setKeyInput] = useState("");

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setProviders(
        await invoke<ProviderSummary[]>("list_model_providers"),
      );
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : String(loadError),
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (isTauri()) void load();
  }, []);

  if (!isTauri()) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("浏览器模式无法编辑模型供应商，请在桌面端操作。")}
      </p>
    );
  }

  function startEdit(provider: ProviderSummary) {
    setEditing({
      originalId: provider.id,
      draft: draftFrom(provider),
      hasKey: provider.hasKey,
    });
    setKeyInput("");
    setError(null);
    setMessage(null);
  }

  function startNew() {
    setEditing({ originalId: null, draft: emptyDraft(), hasKey: false });
    setKeyInput("");
    setError(null);
    setMessage(null);
  }

  function updateDraft(patch: Partial<Draft>) {
    setEditing((previous) =>
      previous ? { ...previous, draft: { ...previous.draft, ...patch } } : previous,
    );
  }

  function updateModel(index: number, patch: Partial<DraftModel>) {
    setEditing((previous) =>
      previous
        ? {
            ...previous,
            draft: {
              ...previous.draft,
              models: previous.draft.models.map((model, current) =>
                current === index ? { ...model, ...patch } : model,
              ),
            },
          }
        : previous,
    );
  }

  function removeModel(index: number) {
    setEditing((previous) =>
      previous
        ? {
            ...previous,
            draft: {
              ...previous.draft,
              models: previous.draft.models.filter(
                (_, current) => current !== index,
              ),
            },
          }
        : previous,
    );
  }

  function validate(draft: Draft): string | null {
    if (!/^[A-Za-z0-9_-]+$/.test(draft.id.trim())) {
      return t("供应商 ID 只能包含字母、数字、- 和 _");
    }
    if (!draft.displayName.trim()) return t("显示名称不能为空");
    if (!draft.baseUrl.trim()) return t("API 地址不能为空");
    if (!draft.apiKeyEnv.trim()) return t("环境变量名不能为空");
    if (draft.models.length === 0) return t("至少保留一个模型");
    for (const model of draft.models) {
      if (!model.name.trim()) return t("模型名称不能为空");
      const limit = model.contextLimit.trim();
      if (limit && (!Number.isFinite(Number(limit)) || Number(limit) <= 0)) {
        return t("上下文上限必须是正整数");
      }
    }
    return null;
  }

  async function save() {
    if (!editing) return;
    const validation = validate(editing.draft);
    if (validation) {
      setMessage(null);
      setError(validation);
      return;
    }
    try {
      await invoke("save_model_provider", {
        provider: {
          id: editing.draft.id.trim(),
          displayName: editing.draft.displayName.trim(),
          baseUrl: editing.draft.baseUrl.trim(),
          apiKeyEnv: editing.draft.apiKeyEnv.trim(),
          models: editing.draft.models.map((model) => ({
            name: model.name.trim(),
            context_limit: model.contextLimit.trim()
              ? Number(model.contextLimit)
              : null,
          })),
          timeoutSeconds: editing.draft.timeout.trim()
            ? Number(editing.draft.timeout)
            : null,
          maxRetries: editing.draft.retries.trim()
            ? Number(editing.draft.retries)
            : null,
          initialRetryIntervalMs: editing.draft.initialInterval.trim()
            ? Number(editing.draft.initialInterval)
            : null,
          maxRetryIntervalMs: editing.draft.maxInterval.trim()
            ? Number(editing.draft.maxInterval)
            : null,
        },
      });
      const key = keyInput.trim();
      if (key) {
        await invoke("set_model_provider_key", {
          id: editing.draft.id.trim(),
          key,
        });
      }
      setEditing(null);
      setKeyInput("");
      await load();
      setError(null);
      setMessage(t("已保存，重启应用后生效"));
    } catch (saveError) {
      setMessage(null);
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      );
    }
  }

  async function clearKey() {
    if (!editing?.originalId) return;
    if (!window.confirm(t("清除该供应商的 API 密钥？"))) return;
    try {
      await invoke("clear_model_provider_key", { id: editing.originalId });
      setEditing((previous) =>
        previous ? { ...previous, hasKey: false } : previous,
      );
      setMessage(t("密钥已清除，重启应用后生效"));
      await load();
    } catch (clearError) {
      setError(
        clearError instanceof Error ? clearError.message : String(clearError),
      );
    }
  }

  async function remove(provider: ProviderSummary) {    if (!window.confirm(t("删除模型供应商“{name}”？", { name: provider.displayName }))) return;
    try {
      await invoke("delete_model_provider", { id: provider.id });
      await load();
      setMessage(t("已删除，重启应用后生效"));
    } catch (deleteError) {
      setError(
        deleteError instanceof Error
          ? deleteError.message
          : String(deleteError),
      );
    }
  }

  if (editing) {
    const { draft, hasKey, originalId } = editing;
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <Cpu className="h-4 w-4 text-muted-foreground" />
            {draft.displayName || (originalId ? originalId : t("新建模型供应商"))}
          </h3>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-sm">
            <span className="font-medium">{t("供应商 ID")}</span>
            <input
              value={draft.id}
              disabled={originalId !== null}
              onChange={(event) => updateDraft({ id: event.target.value })}
              placeholder={t("例如 openrouter")}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 disabled:opacity-60"
            />
          </label>
          <label className="text-sm">
            <span className="font-medium">{t("显示名称")}</span>
            <input
              value={draft.displayName}
              onChange={(event) =>
                updateDraft({ displayName: event.target.value })
              }
              placeholder={t("例如 OpenRouter")}
              className="mt-1 w-full rounded-md border border-input bg-background p-2"
            />
          </label>
        </div>

        <div>
          <label htmlFor="provider-api-key" className="text-sm font-medium">
            {t("API 密钥")}
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="provider-api-key"
              type="password"
              value={keyInput}
              onChange={(event) => setKeyInput(event.target.value)}
              placeholder={
                hasKey
                  ? t("已配置，留空保持不变")
                  : t("未配置（环境变量 {name}）", {
                      name: draft.apiKeyEnv || "...",
                    })
              }
              className="w-full rounded-md border border-input bg-background p-2 font-mono text-sm"
            />
            {hasKey ? (
              <button
                type="button"
                aria-label={t("清除密钥")}
                onClick={() => void clearKey()}
                className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm text-destructive"
              >
                {t("清除密钥")}
              </button>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("密钥写入 Windows 凭据管理器；重启应用后注入环境变量。")}
          </p>
        </div>

        <div className="space-y-3 rounded-md border border-border p-3">
          <p className="text-sm font-medium">{t("自定义设置")}</p>
          <label className="block text-sm">
            <span>{t("API 地址")}</span>
            <input
              value={draft.baseUrl}
              onChange={(event) => updateDraft({ baseUrl: event.target.value })}
              placeholder="https://example.com/v1/chat/completions"
              className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
            />
          </label>
          <div className="grid gap-3 md:grid-cols-3">
            <label className="text-sm">
              <span>{t("环境变量名")}</span>
              <input
                value={draft.apiKeyEnv}
                onChange={(event) =>
                  updateDraft({ apiKeyEnv: event.target.value })
                }
                placeholder="PROVIDER_API_KEY"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
              />
            </label>
            <label className="text-sm">
              <span>{t("超时（秒）")}</span>
              <input
                value={draft.timeout}
                onChange={(event) =>
                  updateDraft({ timeout: event.target.value })
                }
                inputMode="numeric"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
            </label>
            <label className="text-sm">
              <span>{t("重试次数")}</span>
              <input
                value={draft.retries}
                onChange={(event) =>
                  updateDraft({ retries: event.target.value })
                }
                inputMode="numeric"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
            </label>
            <label className="text-sm">
              <span>{t("重试退避初始值（毫秒）")}</span>
              <input
                value={draft.initialInterval}
                onChange={(event) =>
                  updateDraft({ initialInterval: event.target.value })
                }
                inputMode="numeric"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
            </label>
            <label className="text-sm">
              <span>{t("重试退避上限（毫秒）")}</span>
              <input
                value={draft.maxInterval}
                onChange={(event) =>
                  updateDraft({ maxInterval: event.target.value })
                }
                inputMode="numeric"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
            </label>
          </div>
        </div>

        <div>
          <p className="text-sm font-medium">{t("模型目录")}</p>
          <div className="mt-2 space-y-2">
            {draft.models.map((model, index) => (
              <div key={index} className="flex flex-wrap gap-2">
                <input
                  aria-label={t("模型名称 {index}", { index: index + 1 })}
                  value={model.name}
                  onChange={(event) =>
                    updateModel(index, { name: event.target.value })
                  }
                  placeholder={t("模型名称")}
                  className="min-w-40 flex-1 rounded-md border border-input bg-background p-2 text-sm"
                />
                <input
                  aria-label={t("上下文上限 {index}", { index: index + 1 })}
                  value={model.contextLimit}
                  onChange={(event) =>
                    updateModel(index, { contextLimit: event.target.value })
                  }
                  placeholder={t("上下文上限（tokens）")}
                  inputMode="numeric"
                  className="w-40 rounded-md border border-input bg-background p-2 text-sm"
                />
                <button
                  type="button"
                  aria-label={t("删除模型 {index}", { index: index + 1 })}
                  title={t("删除模型")}
                  onClick={() => removeModel(index)}
                  className="rounded-md border border-border px-2 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setEditing((previous) =>
                  previous
                    ? {
                        ...previous,
                        draft: {
                          ...previous.draft,
                          models: [
                            ...previous.draft.models,
                            { name: "", contextLimit: "" },
                          ],
                        },
                      }
                    : previous,
                )
              }
              className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
            >
              <Plus className="h-4 w-4" />
              {t("添加模型")}
            </button>
          </div>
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
              setEditing(null);
              setKeyInput("");
              setError(null);
            }}
            className="rounded-md border border-border px-4 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void save()}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground"
          >
            {t("保存")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Cpu className="h-4 w-4 text-muted-foreground" />
          {t("模型供应商")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("填入各提供商的 API 密钥即可使用其模型；保存后重启应用生效。")}
        </p>
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : (
        <div className="space-y-2">
          {providers.map((provider) => (
            <div
              key={provider.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2.5"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    provider.hasKey ? "bg-emerald-500" : "bg-muted-foreground/40"
                  }`}
                />
                <span className="truncate text-sm font-medium">
                  {provider.displayName}
                </span>
                {!provider.builtin ? (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {t("自定义")}
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-label={t("编辑 {name}", { name: provider.displayName })}
                  onClick={() => startEdit(provider)}
                  className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                >
                  <Pencil className="h-3 w-3" />
                  {t("编辑")}
                </button>
                {!provider.builtin ? (
                  <button
                    type="button"
                    aria-label={t("删除 {name}", { name: provider.displayName })}
                    onClick={() => void remove(provider)}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                    {t("删除")}
                  </button>
                ) : null}
              </span>
            </div>
          ))}
          <button
            type="button"
            onClick={startNew}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <Plus className="h-4 w-4" />
            {t("添加模型供应商")}
          </button>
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
