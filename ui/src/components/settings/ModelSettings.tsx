import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  lookupModelMetadata,
  suggestContextLimit,
} from "../../modelMetadata";
import { getPlatformCapabilities } from "../../platform/policy";
import { Cpu, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useT } from "../../i18n";
import { listBackends } from "../../backendAdmin";
import {
  backendLabel,
  hasManagedProviderConfig,
  type BackendProfile,
} from "../../backendProfiles";
import {
  findBackendPreset,
  inferBackendPreset,
} from "../../backendPresets";
import { backendAuthHintText } from "../../backendAuthHint";
import { loadBackendModels } from "../../backendModels";
import { useAppStore } from "../../state/store";
import {
  providerReloadMessageKey,
  reloadAfterProviderChange,
} from "../../providerReload";

interface ModelEntry {
  name: string;
  context_limit?: number | null;
  original_name?: string | null;
  thinking_preservation_format?: string | null;
}

interface ProviderSummary {
  id: string;
  file: string;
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
  preservesThinking?: boolean | null;
}

interface DraftModel {
  name: string;
  contextLimit: string;
  originalName: string;
  thinkingFormat: string;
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
  preservesThinking: boolean;
}

interface FetchedProviderModel {
  id: string;
  contextLimit?: number | null;
}

function emptyDraft(): Draft {
  return {
    id: "",
    displayName: "",
    baseUrl: "https://",
    apiKeyEnv: "",
    models: [{ name: "", contextLimit: "", originalName: "", thinkingFormat: "" }],
    timeout: "600",
    retries: "3",
    initialInterval: "1000",
    maxInterval: "30000",
    preservesThinking: true,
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
      originalName: model.name,
      thinkingFormat: model.thinking_preservation_format ?? "",
    })),
    timeout: provider.timeoutSeconds ? String(provider.timeoutSeconds) : "",
    retries: provider.maxRetries ? String(provider.maxRetries) : "",
    initialInterval: provider.initialRetryIntervalMs
      ? String(provider.initialRetryIntervalMs)
      : "",
    maxInterval: provider.maxRetryIntervalMs
      ? String(provider.maxRetryIntervalMs)
      : "",
    preservesThinking: provider.preservesThinking ?? false,
  };
}

export function ModelSettings() {
  const t = useT();
  const activeBackend = useAppStore((state) => state.backendStatus);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [backendProfiles, setBackendProfiles] = useState<BackendProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    originalId: string | null;
    file: string | null;
    draft: Draft;
    hasKey: boolean;
  } | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [fetching, setFetching] = useState(false);
  const [fetchedModels, setFetchedModels] =
    useState<FetchedProviderModel[] | null>(null);
  const [selectedFetched, setSelectedFetched] = useState<Set<string>>(
    () => new Set(),
  );

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [nextProviders, list] = await Promise.all([
        invoke<ProviderSummary[]>("list_model_providers"),
        listBackends().catch(() => null),
      ]);
      setProviders(nextProviders);
      setBackendProfiles(list?.profiles ?? []);
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : String(loadError),
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (getPlatformCapabilities().desktop) void load();
  }, []);

  if (!getPlatformCapabilities().desktop) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("浏览器模式无法编辑模型供应商，请在桌面端操作。")}
      </p>
    );
  }

  // Provider config is a capability of the backends that declare it in
  // `backend_list` (`providerConfig`), not of a hardcoded backend id.
  const managedProfiles = backendProfiles.filter(hasManagedProviderConfig);
  const externalProfiles = backendProfiles.filter(
    (profile) => !hasManagedProviderConfig(profile),
  );
  const managedTargets =
    managedProfiles.length > 0
      ? managedProfiles.map((profile) => backendLabel(profile, t)).join(" / ")
      : t("goose（内置）");
  const activeManagesProviders =
    activeBackend === null ||
    managedProfiles.some((profile) => profile.id === activeBackend.activeId);
  const scopeNotices = (
    <>
      <p
        role="note"
        className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        {t("这里的模型供应商与 API 密钥只作用于 {targets}。", {
          targets: managedTargets,
        })}
      </p>
      {!activeManagesProviders ? (
        <p
          role="note"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
        >
          {t("当前活动后端的模型与凭据由该后端自行配置，不受下方设置影响。")}
        </p>
      ) : null}
    </>
  );

  function resetFetch() {
    setFetching(false);
    setFetchedModels(null);
    setSelectedFetched(new Set());
  }

  function startEdit(provider: ProviderSummary) {
    setEditing({
      originalId: provider.id,
      file: provider.file,
      draft: draftFrom(provider),
      hasKey: provider.hasKey,
    });
    setKeyInput("");
    resetFetch();
    setError(null);
    setMessage(null);
  }

  function startNew() {
    setEditing({ originalId: null, file: null, draft: emptyDraft(), hasKey: false });
    setKeyInput("");
    resetFetch();
    setError(null);
    setMessage(null);
  }

  async function fetchModels() {
    if (!editing || fetching) return;
    const baseUrl = editing.draft.baseUrl.trim();
    if (!baseUrl) {
      setError(t("API 地址不能为空"));
      return;
    }
    setFetching(true);
    setFetchedModels(null);
    setSelectedFetched(new Set());
    setError(null);
    try {
      const models = await invoke<FetchedProviderModel[]>(
        "fetch_provider_models",
        {
          baseUrl,
          key: keyInput.trim() || null,
          providerId: editing.originalId,
          file: editing.file,
        },
      );
      setFetchedModels(models);
      if (models.length === 0) {
        setError(t("供应商没有返回可用模型"));
      }
    } catch (fetchError) {
      setError(
        fetchError instanceof Error ? fetchError.message : String(fetchError),
      );
    } finally {
      setFetching(false);
    }
  }

  function toggleFetchedModel(id: string, checked: boolean) {
    setSelectedFetched((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function addSelectedFetchedModels() {
    if (!editing || !fetchedModels) return;
    const existing = new Set(
      editing.draft.models.map((model) => model.name.trim()),
    );
    const additions: DraftModel[] = [];
    for (const model of fetchedModels) {
      if (!selectedFetched.has(model.id) || existing.has(model.id)) continue;
      existing.add(model.id);
      const contextLimit =
        model.contextLimit && model.contextLimit > 0
          ? String(model.contextLimit)
          : suggestContextLimit("", "", model.id);
      additions.push({
        name: model.id,
        contextLimit,
        originalName: "",
        thinkingFormat: "",
      });
    }
    if (additions.length === 0) return;
    updateDraft({ models: [...editing.draft.models, ...additions] });
    setSelectedFetched(new Set());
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

  async function applyProviderReload() {
    const outcome = await reloadAfterProviderChange();
    if (outcome.status === "failed") {
      setMessage(null);
      setError(
        t("配置已更新，但重连失败：{message}", {
          message: outcome.error ?? "",
        }),
      );
      return;
    }
    setError(null);
    setMessage(t(providerReloadMessageKey(outcome.status)));
  }

  async function save() {
    if (!editing) return;
    const validation = validate(editing.draft);
    if (validation) {
      setMessage(null);
      setError(validation);
      return;
    }
    let providerSaved = false;
    const providerId = editing.draft.id.trim();
    const savedFile = editing.file ?? `${providerId}.json`;
    try {
      await invoke("save_model_provider", {
        provider: {
          id: providerId,
          displayName: editing.draft.displayName.trim(),
          baseUrl: editing.draft.baseUrl.trim(),
          apiKeyEnv: editing.draft.apiKeyEnv.trim(),
          models: editing.draft.models.map((model) => ({
            name: model.name.trim(),
            context_limit: model.contextLimit.trim()
              ? Number(model.contextLimit)
              : null,
            original_name: model.originalName || null,
            thinking_preservation_format: model.thinkingFormat,
          })),
          originalFile: editing.file,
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
          preservesThinking: editing.draft.preservesThinking,
        },
      });
      providerSaved = true;
      setEditing((previous) =>
        previous
          ? {
              ...previous,
              originalId: providerId,
              file: savedFile,
            }
          : previous,
      );
      await load();
      const key = keyInput.trim();
      if (key) {
        await invoke("set_model_provider_key", {
          id: providerId,
          key,
          file: savedFile,
        });
      }
      setEditing(null);
      setKeyInput("");
      setError(null);
      await applyProviderReload();
    } catch (saveError) {
      setMessage(
        providerSaved
          ? t("供应商配置已保存，可重试保存 API 密钥")
          : null,
      );
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      );
    }
  }

  async function clearKey() {
    if (!editing?.originalId) return;
    if (!window.confirm(t("清除该供应商的 API 密钥？"))) return;
    try {
      await invoke("clear_model_provider_key", {
        id: editing.originalId,
        file: editing.file,
      });
      setEditing((previous) =>
        previous ? { ...previous, hasKey: false } : previous,
      );
      await applyProviderReload();
      await load();
    } catch (clearError) {
      setError(
        clearError instanceof Error ? clearError.message : String(clearError),
      );
    }
  }

  async function remove(provider: ProviderSummary) {    if (!window.confirm(t("删除模型供应商“{name}”？", { name: provider.displayName }))) return;
    try {
      await invoke("delete_model_provider", {
        id: provider.id,
        file: provider.file,
      });
      await load();
      await applyProviderReload();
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

        {scopeNotices}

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
            {t("密钥写入 Windows 凭据管理器；保存后自动重连内置后端生效。")}
          </p>
        </div>

        <div className="space-y-3 rounded-md border border-border bg-background/60 p-3">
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

        <label className="flex items-start gap-2 rounded-md border border-border bg-background/60 p-3 text-sm">
          <input
            type="checkbox"
            checked={draft.preservesThinking}
            onChange={(event) =>
              updateDraft({ preservesThinking: event.target.checked })
            }
            className="mt-0.5"
          />
          <span>
            <span className="font-medium">{t("保留思考内容")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("在后续回合把模型的思考内容回放给供应商；部分模型需要关闭或改用正文格式。")}
            </span>
          </span>
        </label>

        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">{t("模型目录")}</p>
            <button
              type="button"
              onClick={() => void fetchModels()}
              disabled={fetching}
              className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${fetching ? "animate-spin" : ""}`}
              />
              {fetching ? t("拉取中…") : t("拉取模型")}
            </button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("将按 API 地址请求 /models；密钥优先使用上方输入，否则使用已保存的密钥。")}
          </p>
          {fetchedModels && fetchedModels.length > 0 ? (
            <div
              role="group"
              aria-label={t("可拉取的模型")}
              className="mt-2 rounded-md border border-border bg-background/60 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {t(
                    "共 {count} 个模型，勾选后添加；上下文上限优先取接口返回值，否则使用本地建议。",
                    { count: fetchedModels.length },
                  )}
                </p>
                <button
                  type="button"
                  onClick={addSelectedFetchedModels}
                  disabled={selectedFetched.size === 0}
                  className="shrink-0 rounded-md border border-border px-3 py-1 text-xs disabled:opacity-60"
                >
                  {t("添加所选")}
                </button>
              </div>
              <div className="mt-2 max-h-56 space-y-1 overflow-y-auto">
                {fetchedModels.map((model) => {
                  const added = editing.draft.models.some(
                    (entry) => entry.name.trim() === model.id,
                  );
                  return (
                    <label
                      key={model.id}
                      className="flex items-center gap-2 rounded px-1 py-0.5 text-sm"
                    >
                      <input
                        type="checkbox"
                        aria-label={t("选择模型 {name}", { name: model.id })}
                        disabled={added}
                        checked={added || selectedFetched.has(model.id)}
                        onChange={(event) =>
                          toggleFetchedModel(model.id, event.target.checked)
                        }
                      />
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-xs"
                        title={model.id}
                      >
                        {model.id}
                      </span>
                      {model.contextLimit ? (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {t("上下文 {limit}", { limit: model.contextLimit })}
                        </span>
                      ) : null}
                      {added ? (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t("已添加")}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}
          <div className="mt-2 space-y-2">
            {draft.models.map((model, index) => {
              const metadata = lookupModelMetadata(model.name);
              return (
              <div key={index} className="flex flex-wrap gap-2">
                {metadata ? (
                  <span
                    aria-label={metadata.family}
                    title={metadata.family}
                    className={`flex h-9 w-10 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold ${metadata.tone}`}
                  >
                    {metadata.badge}
                  </span>
                ) : null}
                <input
                  aria-label={t("模型名称 {index}", { index: index + 1 })}
                  value={model.name}
                  onChange={(event) => {
                    const name = event.target.value;
                    updateModel(index, {
                      name,
                      contextLimit: suggestContextLimit(
                        model.name,
                        model.contextLimit,
                        name,
                      ),
                    });
                  }}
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
                <select
                  aria-label={t("思考回放格式 {index}", { index: index + 1 })}
                  value={model.thinkingFormat}
                  onChange={(event) =>
                    updateModel(index, { thinkingFormat: event.target.value })
                  }
                  className="w-44 rounded-md border border-input bg-background p-2 text-sm"
                >
                  <option value="">{t("默认思考回放")}</option>
                  <option value="reasoning_content">
                    reasoning_content
                  </option>
                  <option value="content_prepend">content_prepend</option>
                  <option value="content_xml">content_xml</option>
                </select>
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
              );
            })}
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
                            {
                              name: "",
                              contextLimit: "",
                              originalName: "",
                              thinkingFormat: "",
                            },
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
        {message ? (
          <p className="text-sm text-muted-foreground">{message}</p>
        ) : null}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setKeyInput("");
              resetFetch();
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
          {t("填入各提供商的 API 密钥即可使用其模型；保存后自动重连生效。")}
        </p>
      </div>

      {scopeNotices}

      {externalProfiles.length > 0 ? (
        <section
          aria-label={t("其他后端")}
          className="space-y-2 rounded-md border border-border bg-muted/20 p-3"
        >
          <h4 className="text-sm font-medium">
            {t("其他后端（由各自 CLI 自行配置）")}
          </h4>
          <p className="text-xs text-muted-foreground">
            {t(
              "这些后端使用自身 CLI 的模型与凭据配置；模型列表来自上次会话中后端通过 ACP 返回的选项，在聊天输入框的模型选择器中切换。",
            )}
          </p>
          {externalProfiles.map((profile) => {
            const preset = findBackendPreset(
              profile.preset ?? inferBackendPreset(profile.transport) ?? "",
            );
            const cached = loadBackendModels(profile.id);
            const active = activeBackend?.activeId === profile.id;
            return (
              <div
                key={profile.id}
                className="rounded-lg border border-border bg-background/60 px-3 py-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">
                    {backendLabel(profile, t)}
                  </span>
                  {active ? (
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("当前活动后端")}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {preset
                    ? backendAuthHintText(t, preset.authHint)
                    : t("由该后端自行配置模型与密钥。")}
                </p>
                {cached ? (
                  <div className="mt-2">
                    <p className="text-xs text-muted-foreground">
                      {t("上次会话中该后端返回的模型：")}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {cached.models.map((model) => (
                        <span
                          key={model.value}
                          title={model.name}
                          className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]"
                        >
                          {model.name}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {t(
                      "尚未记录到模型列表；连接并在该后端建立会话后会自动显示。",
                    )}
                  </p>
                )}
              </div>
            );
          })}
        </section>
      ) : null}

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : (
        <div className="space-y-2">
          {providers.map((provider) => (
            <div
              key={provider.file}
              className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/60 px-3 py-2.5"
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
