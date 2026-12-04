import { useEffect, useState } from "react";
import {
  BookOpen,
  MessageSquarePlus,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useAppStore } from "../../state/store";
import { useT } from "../../i18n";
import {
  recipeExtensionFrom,
  type RecipeDefinition,
  type RecipeEntry,
  type RecipeExtension,
  type RecipeParameter,
} from "../../recipes";
import {
  extensionKey,
  extensionName,
  type ExtensionEntry,
} from "../../extensions";

export interface RecipeSettingsProps {
  onStart?: (recipeId: string) => void;
}

interface Draft {
  id: string | null;
  original: RecipeDefinition | null;
  title: string;
  description: string;
  instructions: string;
  prompt: string;
  activities: string[];
  parameters: RecipeParameter[];
  provider: string;
  model: string;
  extensionKeys: string[];
}

const INPUT_TYPES: Array<{ value: RecipeParameter["input_type"]; label: string }> = [
  { value: "string", label: "文本" },
  { value: "number", label: "数字" },
  { value: "boolean", label: "布尔" },
  { value: "date", label: "日期" },
  { value: "file", label: "文件" },
  { value: "select", label: "选择" },
];

const REQUIREMENTS: Array<{
  value: RecipeParameter["requirement"];
  label: string;
}> = [
  { value: "required", label: "必填" },
  { value: "optional", label: "可选" },
  { value: "user_prompt", label: "运行时询问" },
];

function emptyDraft(): Draft {
  return {
    id: null,
    original: null,
    title: "",
    description: "",
    instructions: "",
    prompt: "",
    activities: [],
    parameters: [],
    provider: "",
    model: "",
    extensionKeys: [],
  };
}

function draftFrom(entry: RecipeEntry): Draft {
  return {
    id: entry.id,
    original: entry.recipe,
    title: entry.recipe.title,
    description: entry.recipe.description,
    instructions: entry.recipe.instructions ?? "",
    prompt: entry.recipe.prompt ?? "",
    activities: entry.recipe.activities ?? [],
    parameters: entry.recipe.parameters ?? [],
    provider: entry.recipe.settings?.goose_provider ?? "",
    model: entry.recipe.settings?.goose_model ?? "",
    extensionKeys: (entry.recipe.extensions ?? []).map((item) => item.name),
  };
}

function detectedKeys(...texts: string[]): string[] {
  const keys: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g)) {
      if (!keys.includes(match[1])) keys.push(match[1]);
    }
  }
  return keys;
}

function withDetectedParameters(draft: Draft): Draft {
  const known = new Set(draft.parameters.map((parameter) => parameter.key));
  const added = detectedKeys(draft.instructions, draft.prompt, ...draft.activities)
    .filter((key) => !known.has(key))
    .map<RecipeParameter>((key) => ({
      key,
      input_type: "string",
      requirement: "required",
      description: "",
    }));
  return added.length
    ? { ...draft, parameters: [...draft.parameters, ...added] }
    : draft;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function choices(
  configOptions: unknown,
  id: string,
): Array<{ value: string; name: string }> {
  if (!Array.isArray(configOptions)) return [];
  const option = configOptions.find(
    (item) => typeof item === "object" && item !== null && (item as { id?: string }).id === id,
  ) as { options?: Array<{ value?: string; name?: string }> } | undefined;
  if (!Array.isArray(option?.options)) return [];
  return option.options
    .filter((item) => typeof item.value === "string")
    .map((item) => ({ value: item.value as string, name: item.name ?? item.value as string }));
}

export function RecipeSettings({ onStart }: RecipeSettingsProps) {
  const t = useT();
  const listRecipes = useAppStore((state) => state.listRecipes);
  const saveRecipe = useAppStore((state) => state.saveRecipe);
  const deleteRecipe = useAppStore((state) => state.deleteRecipe);
  const listExtensions = useAppStore((state) => state.listExtensions);
  const configOptions = useAppStore((state) => state.configOptions);

  const [entries, setEntries] = useState<RecipeEntry[]>([]);
  const [extensions, setExtensions] = useState<ExtensionEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [activityInput, setActivityInput] = useState("");
  const [parameterInput, setParameterInput] = useState("");

  const providers = choices(configOptions, "provider");
  const models = choices(configOptions, "model");

  async function refresh() {
    setLoading(true);
    try {
      setEntries(await listRecipes());
      setError(null);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    void listExtensions()
      .then((result) => setExtensions(result.extensions))
      .catch(() => setExtensions([]));
  }, []);

  function updateText(
    patch: Partial<Pick<Draft, "instructions" | "prompt">>,
  ) {
    setDraft((previous) =>
      previous ? withDetectedParameters({ ...previous, ...patch }) : previous,
    );
  }

  function addActivity() {
    const value = activityInput.trim();
    if (!value) return;
    setDraft((previous) =>
      previous
        ? withDetectedParameters({
            ...previous,
            activities: [...previous.activities, value],
          })
        : previous,
    );
    setActivityInput("");
  }

  function removeActivity(index: number) {
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            activities: previous.activities.filter(
              (_, current) => current !== index,
            ),
          }
        : previous,
    );
  }

  function addParameter() {
    const key = parameterInput.trim();
    if (!key) return;
    setDraft((previous) => {
      if (!previous) return previous;
      if (previous.parameters.some((parameter) => parameter.key === key)) {
        return previous;
      }
      return {
        ...previous,
        parameters: [
          ...previous.parameters,
          {
            key,
            input_type: "string",
            requirement: "required",
            description: "",
          },
        ],
      };
    });
    setParameterInput("");
  }

  function updateParameter(index: number, patch: Partial<RecipeParameter>) {
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            parameters: previous.parameters.map((parameter, current) =>
              current === index ? { ...parameter, ...patch } : parameter,
            ),
          }
        : previous,
    );
  }

  function removeParameter(index: number) {
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            parameters: previous.parameters.filter(
              (_, current) => current !== index,
            ),
          }
        : previous,
    );
  }

  function toggleExtension(key: string) {
    setDraft((previous) => {
      if (!previous) return previous;
      const selected = previous.extensionKeys.includes(key);
      return {
        ...previous,
        extensionKeys: selected
          ? previous.extensionKeys.filter((item) => item !== key)
          : [...previous.extensionKeys, key],
      };
    });
  }

  async function save() {
    if (!draft) return;
    const title = draft.title.trim();
    const instructions = draft.instructions.trim();
    const prompt = draft.prompt.trim();
    if (!title) {
      setError(t("配方标题不能为空"));
      return;
    }
    if (!instructions && !prompt) {
      setError(t("指令和消息至少填写一项"));
      return;
    }

    const settings = { ...(draft.original?.settings ?? {}) };
    if (draft.provider.trim()) {
      settings.goose_provider = draft.provider.trim();
    } else {
      delete settings.goose_provider;
    }
    if (draft.model.trim()) {
      settings.goose_model = draft.model.trim();
    } else {
      delete settings.goose_model;
    }

    const originalExtensions = draft.original?.extensions ?? [];
    const loadedKeys = new Set(extensions.map((item) => extensionKey(item.extension)));
    const preserved = originalExtensions.filter(
      (item) => !loadedKeys.has(item.name),
    );
    const selected = extensions
      .filter((item) =>
        draft.extensionKeys.includes(extensionKey(item.extension)),
      )
      .map((item) => recipeExtensionFrom(item.extension))
      .filter((item): item is RecipeExtension => item !== null);

    const recipe: RecipeDefinition = {
      ...(draft.original ?? {}),
      version: draft.original?.version ?? "1.0.0",
      title,
      description: draft.description.trim(),
      instructions: instructions || undefined,
      prompt: prompt || undefined,
      activities: draft.activities.length ? draft.activities : undefined,
      parameters: draft.parameters.length ? draft.parameters : undefined,
      extensions:
        preserved.length + selected.length > 0
          ? [...preserved, ...selected]
          : undefined,
      settings: Object.keys(settings).length ? settings : undefined,
    };

    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await saveRecipe(recipe, draft.id ?? undefined);
      setDraft(null);
      setMessage(t("配方已保存"));
      await refresh();
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: RecipeEntry) {
    if (!window.confirm(t("删除配方“{name}”？", { name: entry.recipe.title }))) return;
    setError(null);
    try {
      await deleteRecipe(entry.id);
      setMessage(t("已删除配方“{name}”", { name: entry.recipe.title }));
      await refresh();
    } catch (deleteError) {
      setError(errorMessage(deleteError));
    }
  }

  if (draft) {
    return (
      <div className="space-y-5">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <BookOpen className="h-4 w-4 text-muted-foreground" />
          {draft.id ? t("编辑配方") : t("新建配方")}
        </h3>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm">
            <span>{t("标题")}</span>
            <input
              aria-label={t("配方标题")}
              value={draft.title}
              onChange={(event) =>
                setDraft({ ...draft, title: event.target.value })
              }
              placeholder={t("例如 代码审查")}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("描述")}</span>
            <input
              aria-label={t("配方描述")}
              value={draft.description}
              onChange={(event) =>
                setDraft({ ...draft, description: event.target.value })
              }
              placeholder={t("这个配方做什么")}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
        </div>

        <div className="space-y-3 rounded-md border border-border p-3">
          <p className="text-sm font-medium">{t("指令")}</p>
          <label className="block text-sm">
            <span className="text-xs text-muted-foreground">
              {t("发送给模型的系统指令，可用 {{参数名}}")}
            </span>
            <textarea
              aria-label={t("配方指令")}
              value={draft.instructions}
              onChange={(event) =>
                updateText({ instructions: event.target.value })
              }
              rows={4}
              placeholder={t("例如：你是代码审查助手，检查 {{path}} 中的改动")}
              className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
        </div>

        <div className="space-y-3 rounded-md border border-border p-3">
          <p className="text-sm font-medium">{t("活动")}</p>
          <label className="block text-sm">
            <span className="text-xs text-muted-foreground">
              {t("显示在配方聊天窗口顶部的消息，支持 Markdown")}
            </span>
            <textarea
              aria-label={t("配方消息")}
              value={draft.prompt}
              onChange={(event) => updateText({ prompt: event.target.value })}
              rows={3}
              placeholder={t("为你的配方输入面向用户的介绍消息")}
              className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>

          <div>
            <p className="text-xs text-muted-foreground">{t("活动按钮")}</p>
            <div className="mt-1 flex gap-2">
              <input
                aria-label={t("新活动")}
                value={activityInput}
                onChange={(event) => setActivityInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    addActivity();
                  }
                }}
                placeholder={t("添加新活动…")}
                className="w-full rounded-md border border-input bg-background p-2 text-sm"
              />
              <button
                type="button"
                onClick={addActivity}
                className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm"
              >
                {t("添加活动")}
              </button>
            </div>
            {draft.activities.length ? (
              <ul className="mt-2 space-y-1">
                {draft.activities.map((activity, index) => (
                  <li
                    key={`${activity}-${index}`}
                    className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1 text-sm"
                  >
                    <span className="min-w-0 truncate">{activity}</span>
                    <button
                      type="button"
                      aria-label={t("删除活动 {index}", { index: index + 1 })}
                      onClick={() => removeActivity(index)}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:text-destructive"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>

        <div className="space-y-3 rounded-md border border-border p-3">
          <p className="text-sm font-medium">{t("参数")}</p>
          <p className="text-xs text-muted-foreground">
            {t("自动从指令、消息和活动中的 {{参数名}} 检测，也可以手动添加。")}
          </p>
          {draft.parameters.length ? (
            <ul className="space-y-2">
              {draft.parameters.map((parameter, index) => (
                <li
                  key={`${parameter.key}-${index}`}
                  className="grid gap-2 rounded-md bg-muted/40 p-2 md:grid-cols-[1fr_1.4fr_auto_auto_auto]"
                >
                  <input
                    aria-label={t("参数名 {index}", { index: index + 1 })}
                    value={parameter.key}
                    onChange={(event) =>
                      updateParameter(index, { key: event.target.value })
                    }
                    className="rounded-md border border-input bg-background p-1.5 text-sm"
                  />
                  <input
                    aria-label={t("参数说明 {index}", { index: index + 1 })}
                    value={parameter.description}
                    onChange={(event) =>
                      updateParameter(index, {
                        description: event.target.value,
                      })
                    }
                    placeholder={t("说明")}
                    className="rounded-md border border-input bg-background p-1.5 text-sm"
                  />
                  <select
                    aria-label={t("参数类型 {index}", { index: index + 1 })}
                    value={parameter.input_type}
                    onChange={(event) =>
                      updateParameter(index, {
                        input_type: event.target
                          .value as RecipeParameter["input_type"],
                      })
                    }
                    className="rounded-md border border-input bg-background p-1.5 text-sm"
                  >
                    {INPUT_TYPES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {t(item.label)}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={t("参数要求 {index}", { index: index + 1 })}
                    value={parameter.requirement}
                    onChange={(event) =>
                      updateParameter(index, {
                        requirement: event.target
                          .value as RecipeParameter["requirement"],
                      })
                    }
                    className="rounded-md border border-input bg-background p-1.5 text-sm"
                  >
                    {REQUIREMENTS.map((item) => (
                      <option key={item.value} value={item.value}>
                        {t(item.label)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    aria-label={t("删除参数 {index}", { index: index + 1 })}
                    onClick={() => removeParameter(index)}
                    className="rounded-md border border-border px-2 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("还没有参数。")}</p>
          )}
          <div className="flex gap-2">
            <input
              aria-label={t("新参数名")}
              value={parameterInput}
              onChange={(event) => setParameterInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  addParameter();
                }
              }}
              placeholder={t("输入参数名…")}
              className="w-full rounded-md border border-input bg-background p-2 text-sm"
            />
            <button
              type="button"
              onClick={addParameter}
              className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm"
            >
              {t("添加参数")}
            </button>
          </div>
        </div>

        <div className="space-y-3 rounded-md border border-border p-3">
          <p className="text-sm font-medium">{t("运行设置")}</p>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block text-sm">
              <span>{t("提供商（可选）")}</span>
              <input
                aria-label={t("配方提供商")}
                list="recipe-providers"
                value={draft.provider}
                onChange={(event) =>
                  setDraft({ ...draft, provider: event.target.value })
                }
                placeholder={t("留空使用默认提供商")}
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
              <datalist id="recipe-providers">
                {providers.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.name}
                  </option>
                ))}
              </datalist>
            </label>
            <label className="block text-sm">
              <span>{t("模型（可选）")}</span>
              <input
                aria-label={t("配方模型")}
                list="recipe-models"
                value={draft.model}
                onChange={(event) =>
                  setDraft({ ...draft, model: event.target.value })
                }
                placeholder={t("留空使用默认模型")}
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
              <datalist id="recipe-models">
                {models.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.name}
                  </option>
                ))}
              </datalist>
            </label>
          </div>

          <div>
            <p className="text-sm">{t("扩展（可选）")}</p>
            <p className="text-xs text-muted-foreground">
              {t("选择运行此配方时可用的扩展，留空使用默认扩展。")}
            </p>
            {extensions.length ? (
              <ul className="mt-2 grid gap-1 md:grid-cols-2">
                {extensions.map((item) => {
                  const key = extensionKey(item.extension);
                  return (
                    <li key={key}>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          aria-label={t("配方扩展 {name}", {
                            name: extensionName(item.extension),
                          })}
                          checked={draft.extensionKeys.includes(key)}
                          onChange={() => toggleExtension(key)}
                        />
                        <span className="truncate">
                          {extensionName(item.extension)}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("还没有可选的扩展。")}
              </p>
            )}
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
              setDraft(null);
              setError(null);
            }}
            className="rounded-md border border-border px-4 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {t("保存配方")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <BookOpen className="h-4 w-4 text-muted-foreground" />
            {t("配方")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("把常用提示词保存为配方，便于重复使用。")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setDraft(emptyDraft());
            setError(null);
            setMessage(null);
          }}
          className="flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
        >
          <Plus className="h-4 w-4" />
          {t("新建配方")}
        </button>
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("还没有配方。")}</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="rounded-lg border border-border px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {entry.recipe.title}
                  </span>
                  {entry.schedule_cron ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("定时")}
                    </span>
                  ) : null}
                  {entry.slash_command ? (
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      /{entry.slash_command}
                    </code>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {onStart ? (
                    <button
                      type="button"
                      aria-label={t("开始对话 {name}", { name: entry.recipe.title })}
                      title={t("用该配方开始新对话")}
                      onClick={() => onStart(entry.id)}
                      className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                    >
                      <MessageSquarePlus className="h-3 w-3" />
                      {t("开始对话")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={t("编辑 {name}", { name: entry.recipe.title })}
                    title={t("编辑")}
                    onClick={() => {
                      setDraft(draftFrom(entry));
                      setError(null);
                      setMessage(null);
                    }}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <Pencil className="h-3 w-3" />
                    {t("编辑")}
                  </button>
                  <button
                    type="button"
                    aria-label={t("删除 {name}", { name: entry.recipe.title })}
                    title={t("删除")}
                    onClick={() => void remove(entry)}
                    className="rounded-md border border-border px-2 py-1 text-xs text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </span>
              </div>
              {entry.recipe.description ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {entry.recipe.description}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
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
