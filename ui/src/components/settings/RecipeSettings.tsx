import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import {
  BookOpen,
  ChevronDown,
  Copy,
  Download,
  FilePlus,
  Link2,
  MessageSquarePlus,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useAppStore } from "../../state/store";
import { useT } from "../../i18n";
import { useCapability } from "../../backendCapabilities";
import {
  recipeExtensionFrom,
  type RecipeDefinition,
  type RecipeEntry,
  type RecipeExtension,
  type RecipeParameter,
  type RecipeResponse,
  type SubRecipe,
} from "../../recipes";
import {
  extensionKey,
  extensionName,
  type ExtensionEntry,
} from "../../extensions";
import {
  loadRecipeSources,
  recipeHash,
  recipeSourceFor,
  recordRecipeImport,
  recordRecipeSave,
  removeRecipeSource,
} from "../../recipeSources";
import { SessionRenameDialog } from "../SessionRenameDialog";
import { UnsupportedNotice } from "../UnsupportedNotice";

export interface RecipeSettingsProps {
  onStart?: (recipeId: string) => void;
}

interface Draft {
  id: string | null;
  original: RecipeDefinition | null;
  lastModified: string | null;
  title: string;
  description: string;
  instructions: string;
  prompt: string;
  message: string;
  activities: string[];
  parameters: RecipeParameter[];
  provider: string;
  model: string;
  extensionKeys: string[];
  jsonSchema: string;
  subRecipes: SubRecipe[];
}

interface SubDraft {
  index: number | null;
  name: string;
  path: string;
  description: string;
  sequential: boolean;
  values: Array<{ name: string; value: string }>;
  libraryId: string;
}

interface SubCreateDraft {
  name: string;
  title: string;
  description: string;
  instructions: string;
  toolDescription: string;
  sequential: boolean;
  values: Array<{ name: string; value: string }>;
}

interface ImportDraft {
  deeplink: string;
  content: string;
}

function emptyPair(): { name: string; value: string } {
  return { name: "", value: "" };
}

function pairsToRecord(
  pairs: Array<{ name: string; value: string }>,
): Record<string, string> | undefined {
  const record: Record<string, string> = {};
  for (const pair of pairs) {
    if (pair.name.trim()) record[pair.name.trim()] = pair.value;
  }
  return Object.keys(record).length ? record : undefined;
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
    lastModified: null,
    title: "",
    description: "",
    instructions: "",
    prompt: "",
    message: "",
    activities: [],
    parameters: [],
    provider: "",
    model: "",
    extensionKeys: [],
    jsonSchema: "",
    subRecipes: [],
  };
}

function splitActivities(activities: string[]): {
  message: string;
  buttons: string[];
} {
  const messageActivity = activities.find((activity) =>
    activity.toLowerCase().startsWith("message:"),
  );
  return {
    message: messageActivity ? messageActivity.replace(/^message:/i, "") : "",
    buttons: activities.filter(
      (activity) => !activity.toLowerCase().startsWith("message:"),
    ),
  };
}

function draftFrom(entry: RecipeEntry): Draft {
  const activities = splitActivities(entry.recipe.activities ?? []);
  return {
    id: entry.id,
    original: entry.recipe,
    lastModified: entry.last_modified,
    title: entry.recipe.title,
    description: entry.recipe.description,
    instructions: entry.recipe.instructions ?? "",
    prompt: entry.recipe.prompt ?? "",
    message: activities.message,
    activities: activities.buttons,
    parameters: entry.recipe.parameters ?? [],
    provider: entry.recipe.settings?.goose_provider ?? "",
    model: entry.recipe.settings?.goose_model ?? "",
    extensionKeys: (entry.recipe.extensions ?? []).map((item) => item.name),
    jsonSchema: entry.recipe.response?.json_schema
      ? JSON.stringify(entry.recipe.response.json_schema, null, 2)
      : "",
    subRecipes: entry.recipe.sub_recipes ?? [],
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
  const added = detectedKeys(
    draft.instructions,
    draft.prompt,
    draft.message,
    ...draft.activities,
  )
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
  const decodeRecipe = useAppStore((state) => state.decodeRecipe);
  const parseRecipe = useAppStore((state) => state.parseRecipe);
  const encodeRecipe = useAppStore((state) => state.encodeRecipe);
  const recipeToYaml = useAppStore((state) => state.recipeToYaml);
  const workspace = useAppStore((state) => state.workspace);
  const listExtensions = useAppStore((state) => state.listExtensions);
  const configOptions = useAppStore((state) => state.configOptions);
  const disabled = useCapability("recipes") === "off";

  const [entries, setEntries] = useState<RecipeEntry[]>([]);
  const [query, setQuery] = useState("");
  const [extensions, setExtensions] = useState<ExtensionEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [activityInput, setActivityInput] = useState("");
  const [parameterInput, setParameterInput] = useState("");
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [subDraft, setSubDraft] = useState<SubDraft | null>(null);
  const [subCreate, setSubCreate] = useState<SubCreateDraft | null>(null);
  const [importDraft, setImportDraft] = useState<ImportDraft | null>(null);
  const [reimportId, setReimportId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [, setSourcesReady] = useState(false);
  const [duplicating, setDuplicating] = useState<RecipeEntry | null>(null);

  const providers = choices(configOptions, "provider");
  const models = choices(configOptions, "model");

  useEffect(() => {
    void loadRecipeSources().then(() => setSourcesReady(true));
  }, []);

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
    if (disabled) return;
    void refresh();
    void listExtensions()
      .then((result) => setExtensions(result.extensions))
      .catch(() => setExtensions([]));
  }, [disabled]);

  function updateText(
    patch: Partial<Pick<Draft, "instructions" | "prompt" | "message">>,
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
    const description = draft.description.trim();
    const instructions = draft.instructions.trim();
    const prompt = draft.prompt.trim();
    if (!title || !description || !instructions) {
      setError(t("标题、描述和指令不能为空"));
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

    let response: RecipeResponse | undefined;
    if (draft.jsonSchema.trim()) {
      try {
        response = { json_schema: JSON.parse(draft.jsonSchema) };
      } catch {
        setError(t("响应 JSON Schema 不是合法 JSON"));
        return;
      }
    }

    const activities = draft.message.trim()
      ? [`message:${draft.message.trim()}`, ...draft.activities]
      : draft.activities;

    const recipe: RecipeDefinition = {
      ...(draft.original ?? {}),
      version: draft.original?.version ?? "1.0.0",
      title,
      description: draft.description.trim(),
      instructions: instructions || undefined,
      prompt: prompt || undefined,
      activities: activities.length ? activities : undefined,
      parameters: draft.parameters.length ? draft.parameters : undefined,
      extensions:
        preserved.length + selected.length > 0
          ? [...preserved, ...selected]
          : undefined,
      settings: Object.keys(settings).length ? settings : undefined,
      response,
      sub_recipes: draft.subRecipes.length ? draft.subRecipes : undefined,
    };

    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      if (draft.id) {
        let current: RecipeEntry | undefined;
        try {
          current = (await listRecipes()).find(
            (entry) => entry.id === draft.id,
          );
        } catch (checkError) {
          setError(
            t("无法确认配方是否被外部修改：{error}", {
              error: errorMessage(checkError),
            }),
          );
          return;
        }
        if (current && current.last_modified !== draft.lastModified) {
          if (
            !window.confirm(
              t(
                "配方文件已被外部修改。继续保存会覆盖这些改动；取消后可点「另存为副本」保留当前内容。",
              ),
            )
          ) {
            return;
          }
        }
      }
      await saveRecipe(recipe, draft.id ?? undefined);
      if (draft.id) {
        try {
          await recordRecipeSave(draft.id, recipe);
        } catch {
          setMessage(t("配方已保存，但来源记录更新失败"));
        }
      }
      setDraft(null);
      setMessage(t("配方已保存"));
      await refresh();
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function reinstallFromLink() {
    if (!draft?.id) return;
    const entry = recipeSourceFor(draft.id);
    if (!entry || entry.sourceKind !== "deeplink") return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const recipe = await decodeRecipe(entry.source);
      if ((await recipeHash(recipe)) === entry.savedHash) {
        setMessage(t("链接内容没有变化"));
        return;
      }
      if (
        !window.confirm(
          t("链接内容已变化，重新导入会覆盖当前配方。继续吗？"),
        )
      ) {
        return;
      }
      await saveRecipe(recipe, draft.id);
      await recordRecipeSave(draft.id, recipe);
      setDraft(null);
      setMessage(t("已从链接重新导入配方"));
      await refresh();
    } catch (reinstallError) {
      setError(errorMessage(reinstallError));
    } finally {
      setSaving(false);
    }
  }

  async function copyLink(entry: RecipeEntry) {
    setError(null);
    try {
      const link = await encodeRecipe(entry.recipe);
      await navigator.clipboard.writeText(link);
      setMessage(t("已复制配方链接"));
    } catch (linkError) {
      setError(errorMessage(linkError));
    }
  }

  async function exportYaml(entry: RecipeEntry) {
    setError(null);
    try {
      const yaml = await recipeToYaml(entry.recipe);
      if (getPlatformCapabilities().desktop && workspace) {
        const relative = `${entry.id}.yaml`;
        await invoke("write_workspace_file", {
          workspace,
          relative,
          content: yaml,
        });
        setMessage(t("已导出到 {path}", { path: relative }));
      } else {
        await navigator.clipboard.writeText(yaml);
        setMessage(t("已复制配方 YAML"));
      }
    } catch (yamlError) {
      setError(errorMessage(yamlError));
    }
  }

  function openAddSubRecipe() {
    setSubDraft({
      index: null,
      name: "",
      path: "",
      description: "",
      sequential: false,
      values: [emptyPair()],
      libraryId: "",
    });
    setError(null);
  }

  function openEditSubRecipe(index: number) {
    const sub = draft?.subRecipes[index];
    if (!sub) return;
    setSubDraft({
      index,
      name: sub.name,
      path: sub.path,
      description: sub.description ?? "",
      sequential: sub.sequential_when_repeated ?? false,
      values: Object.entries(sub.values ?? {}).map(([name, value]) => ({
        name,
        value,
      })),
      libraryId: "",
    });
    setError(null);
  }

  function saveSubDraft() {
    if (!subDraft || !draft) return;
    const name = subDraft.name.trim();
    const path = subDraft.path.trim();
    if (!name || !path) {
      setError(t("子配方名称和路径不能为空"));
      return;
    }
    if (
      draft.subRecipes.some(
        (item, index) => item.name === name && index !== subDraft.index,
      )
    ) {
      setError(t("已存在同名子配方"));
      return;
    }
    const sub: SubRecipe = {
      name,
      path,
      description: subDraft.description.trim() || undefined,
      sequential_when_repeated: subDraft.sequential,
      values: pairsToRecord(subDraft.values),
    };
    const next = [...draft.subRecipes];
    if (subDraft.index === null) {
      next.push(sub);
    } else {
      next[subDraft.index] = sub;
    }
    setDraft({ ...draft, subRecipes: next });
    setSubDraft(null);
    setError(null);
  }

  function removeSubRecipe(index: number) {
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            subRecipes: previous.subRecipes.filter(
              (_, current) => current !== index,
            ),
          }
        : previous,
    );
  }

  function openCreateSubRecipe() {
    setSubCreate({
      name: "",
      title: "",
      description: "",
      instructions: "",
      toolDescription: "",
      sequential: false,
      values: [emptyPair()],
    });
    setError(null);
  }

  async function saveCreateSubRecipe() {
    if (!subCreate || !draft) return;
    const name = subCreate.name.trim();
    const title = subCreate.title.trim();
    const description = subCreate.description.trim();
    const instructions = subCreate.instructions.trim();
    if (!name || !title || !description || !instructions) {
      setError(t("子配方名称、标题、描述和指令不能为空"));
      return;
    }
    if (draft.subRecipes.some((item) => item.name === name)) {
      setError(t("已存在同名子配方"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const id = await saveRecipe({
        version: "1.0.0",
        title,
        description,
        instructions,
      });
      const updated = await listRecipes();
      setEntries(updated);
      const created = updated.find((entry) => entry.id === id);
      if (!created) {
        throw new Error(t("找不到刚创建的子配方"));
      }
      const sub: SubRecipe = {
        name,
        path: created.file_path,
        description:
          subCreate.toolDescription.trim() || description || undefined,
        sequential_when_repeated: subCreate.sequential,
        values: pairsToRecord(subCreate.values),
      };
      setDraft((previous) =>
        previous
          ? { ...previous, subRecipes: [...previous.subRecipes, sub] }
          : previous,
      );
      setSubCreate(null);
      setMessage(t("子配方已创建并添加"));
    } catch (createError) {
      setError(errorMessage(createError));
    } finally {
      setSaving(false);
    }
  }

  async function runImport() {
    if (!importDraft) return;
    const deeplink = importDraft.deeplink.trim();
    const content = importDraft.content;
    if (!deeplink && !content.trim()) {
      setError(t("请粘贴配方链接或内容"));
      return;
    }
    setImporting(true);
    setError(null);
    try {
      const recipe = deeplink
        ? await decodeRecipe(deeplink)
        : await parseRecipe(content);
      const extensions = (recipe.extensions ?? []).filter(
        (extension) =>
          extension.type !== "builtin" && extension.type !== "platform",
      );
      if (extensions.length > 0) {
        const commands = extensions
          .filter(
            (extension) =>
              extension.type === "stdio" &&
              typeof extension.cmd === "string" &&
              extension.cmd.trim().length > 0,
          )
          .map((extension) => extension.cmd as string);
        const detail = commands.length
          ? t("运行时会启动本地命令：{commands}", {
              commands: commands.join("；"),
            })
          : t("运行时会启用：{names}", {
              names: extensions
                .map((extension) => extension.name || extension.type)
                .join("、"),
            });
        if (
          !window.confirm(
            t("该配方包含 {count} 个扩展。{detail} 仍要导入吗？", {
              count: extensions.length,
              detail,
            }),
          )
        ) {
          return;
        }
      }
      if (reimportId) {
        if (
          !window.confirm(t("重新导入会覆盖当前配方。继续吗？"))
        ) {
          return;
        }
        await saveRecipe(recipe, reimportId);
        try {
          await recordRecipeSave(reimportId, recipe);
        } catch {
          setMessage(t("配方已保存，但来源记录更新失败"));
        }
        setReimportId(null);
        setImportDraft(null);
        setMessage(t("配方已重新导入"));
        await refresh();
        return;
      }
      const id = await saveRecipe(recipe);
      try {
        await recordRecipeImport(
          id,
          recipe,
          deeplink || "content",
          deeplink ? "deeplink" : "content",
        );
      } catch {
        setMessage(t("配方已导入，但来源记录更新失败"));
      }
      setImportDraft(null);
      setReimportId(null);
      setMessage(t("配方已导入"));
      await refresh();
    } catch (importError) {
      setError(errorMessage(importError));
    } finally {
      setImporting(false);
    }
  }

  function updateSubValue(
    target: "subDraft" | "subCreate",
    index: number,
    patch: Partial<{ name: string; value: string }>,
  ) {
    if (target === "subDraft") {
      setSubDraft((previous) =>
        previous
          ? {
              ...previous,
              values: previous.values.map((pair, current) =>
                current === index ? { ...pair, ...patch } : pair,
              ),
            }
          : previous,
      );
    } else {
      setSubCreate((previous) =>
        previous
          ? {
              ...previous,
              values: previous.values.map((pair, current) =>
                current === index ? { ...pair, ...patch } : pair,
              ),
            }
          : previous,
      );
    }
  }

  async function remove(entry: RecipeEntry) {
    let changed = false;
    try {
      const current = (await listRecipes()).find(
        (candidate) => candidate.id === entry.id,
      );
      changed = Boolean(
        current && current.last_modified !== entry.last_modified,
      );
    } catch (checkError) {
      setError(
        t("无法确认配方是否被外部修改：{error}", {
          error: errorMessage(checkError),
        }),
      );
      return;
    }
    await loadRecipeSources();
    const imported = recipeSourceFor(entry.id);
    if (imported && (await recipeHash(entry.recipe)) !== imported.savedHash) {      setError(
        t("配方“{name}”在导入后被修改，已取消删除。", {
          name: entry.recipe.title,
        }),
      );
      return;
    }
    const question = changed
      ? t("配方“{name}”已被外部修改。删除会一并丢失这些改动，仍要删除吗？", {
          name: entry.recipe.title,
        })
      : t("删除配方“{name}”？", { name: entry.recipe.title });
    if (!window.confirm(question)) return;
    setError(null);
    try {
      await deleteRecipe(entry.id);
      try {
        await removeRecipeSource(entry.id);
      } catch {
        setMessage(t("配方已删除，但来源记录更新失败"));
      }
      setMessage(t("已删除配方“{name}”", { name: entry.recipe.title }));
      await refresh();
    } catch (deleteError) {
      setError(errorMessage(deleteError));
    }
  }

  function renderValues(
    target: "subDraft" | "subCreate",
    values: Array<{ name: string; value: string }>,
    onAdd: () => void,
  ) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium">{t("预配置值")}</p>
        {values.map((pair, index) => (
          <div key={index} className="flex gap-2">
            <input
              aria-label={t("子配方值名 {index}", { index: index + 1 })}
              value={pair.name}
              onChange={(event) =>
                updateSubValue(target, index, { name: event.target.value })
              }
              placeholder={t("参数名")}
              className="w-full rounded-md border border-input bg-background p-2 text-sm"
            />
            <input
              aria-label={t("子配方值 {index}", { index: index + 1 })}
              value={pair.value}
              onChange={(event) =>
                updateSubValue(target, index, { value: event.target.value })
              }
              placeholder={t("值")}
              className="w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </div>
        ))}
        <button
          type="button"
          onClick={onAdd}
          className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
        >
          <Plus className="h-4 w-4" />
          {t("添加值")}
        </button>
      </div>
    );
  }

  if (disabled) {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <BookOpen className="h-4 w-4 text-muted-foreground" />
            {t("配方")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("把常用提示词保存为配方，便于重复使用。")}
          </p>
        </div>
        <UnsupportedNotice capability="recipes" />
      </div>
    );
  }

  if (importDraft) {
    return (
      <div className="space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Upload className="h-4 w-4 text-muted-foreground" />
          {t("导入配方")}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t("粘贴 goose 配方链接，或粘贴/选择 YAML 或 JSON 配方文件。")}
        </p>
        <label className="block text-sm">
          <span>{t("配方链接")}</span>
          <input
            aria-label={t("配方链接")}
            value={importDraft.deeplink}
            onChange={(event) =>
              setImportDraft({ ...importDraft, deeplink: event.target.value })
            }
            placeholder="goose://recipe?config=..."
            className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
          />
        </label>
        <p className="text-center text-xs text-muted-foreground">{t("或")}</p>
        <label className="block text-sm">
          <span>{t("配方文件内容")}</span>
          <textarea
            aria-label={t("配方文件内容")}
            value={importDraft.content}
            onChange={(event) =>
              setImportDraft({ ...importDraft, content: event.target.value })
            }
            rows={8}
            placeholder={t("粘贴 YAML 或 JSON 内容")}
            className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
          />
        </label>
        <input
          type="file"
          accept=".yaml,.yml,.json"
          aria-label={t("选择配方文件")}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            void file.text().then((text) =>
              setImportDraft((previous) =>
                previous ? { ...previous, content: text } : previous,
              ),
            );
          }}
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setImportDraft(null);
              setReimportId(null);
              setError(null);
            }}
            className="rounded-md border border-border px-4 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void runImport()}
            disabled={importing}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {importing ? t("导入中…") : t("导入")}
          </button>
        </div>
      </div>
    );
  }

  if (draft && subDraft) {
    return (
      <div className="space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <FilePlus className="h-4 w-4 text-muted-foreground" />
          {subDraft.index === null ? t("添加子配方") : t("编辑子配方")}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t("子配方可在执行过程中作为工具调用。")}
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm">
            <span>{t("名称")}</span>
            <input
              aria-label={t("子配方名称")}
              value={subDraft.name}
              onChange={(event) =>
                setSubDraft({ ...subDraft, name: event.target.value })
              }
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("从配方库选择")}</span>
            <select
              aria-label={t("从配方库选择")}
              value={subDraft.libraryId}
              onChange={(event) => {
                const entry = entries.find(
                  (item) => item.id === event.target.value,
                );
                setSubDraft({
                  ...subDraft,
                  libraryId: event.target.value,
                  name: subDraft.name || entry?.id || "",
                  path: entry?.file_path ?? subDraft.path,
                  description:
                    subDraft.description || entry?.recipe.description || "",
                });
              }}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            >
              <option value="">{t("手动填写路径")}</option>
              {entries
                .filter((entry) => entry.id !== draft.id)
                .map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.recipe.title}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <label className="block text-sm">
          <span>{t("路径")}</span>
          <input
            aria-label={t("子配方路径")}
            value={subDraft.path}
            onChange={(event) =>
              setSubDraft({ ...subDraft, path: event.target.value })
            }
            className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
          />
        </label>
        <label className="block text-sm">
          <span>{t("描述")}</span>
          <input
            aria-label={t("子配方描述")}
            value={subDraft.description}
            onChange={(event) =>
              setSubDraft({ ...subDraft, description: event.target.value })
            }
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={subDraft.sequential}
            onChange={(event) =>
              setSubDraft({ ...subDraft, sequential: event.target.checked })
            }
          />
          {t("重复调用时顺序执行")}
        </label>
        {renderValues("subDraft", subDraft.values, () =>
          setSubDraft({
            ...subDraft,
            values: [...subDraft.values, emptyPair()],
          }),
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setSubDraft(null);
              setError(null);
            }}
            className="rounded-md border border-border px-4 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={saveSubDraft}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground"
          >
            {t("确定")}
          </button>
        </div>
      </div>
    );
  }

  if (draft && subCreate) {
    return (
      <div className="space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <FilePlus className="h-4 w-4 text-muted-foreground" />
          {t("创建新子配方")}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t("创建并保存一个配方，然后把它作为工具加入当前配方。")}
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm">
            <span>{t("工具名称")}</span>
            <input
              aria-label={t("子配方名称")}
              value={subCreate.name}
              onChange={(event) =>
                setSubCreate({ ...subCreate, name: event.target.value })
              }
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("标题")}</span>
            <input
              aria-label={t("子配方标题")}
              value={subCreate.title}
              onChange={(event) =>
                setSubCreate({ ...subCreate, title: event.target.value })
              }
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
        </div>
        <label className="block text-sm">
          <span>{t("描述")}</span>
          <input
            aria-label={t("子配方描述")}
            value={subCreate.description}
            onChange={(event) =>
              setSubCreate({ ...subCreate, description: event.target.value })
            }
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="block text-sm">
          <span>{t("指令")}</span>
          <textarea
            aria-label={t("子配方指令")}
            value={subCreate.instructions}
            onChange={(event) =>
              setSubCreate({ ...subCreate, instructions: event.target.value })
            }
            rows={4}
            className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="block text-sm">
          <span>{t("工具描述")}</span>
          <input
            aria-label={t("子配方工具描述")}
            value={subCreate.toolDescription}
            onChange={(event) =>
              setSubCreate({
                ...subCreate,
                toolDescription: event.target.value,
              })
            }
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={subCreate.sequential}
            onChange={(event) =>
              setSubCreate({ ...subCreate, sequential: event.target.checked })
            }
          />
          {t("重复调用时顺序执行")}
        </label>
        {renderValues("subCreate", subCreate.values, () =>
          setSubCreate({
            ...subCreate,
            values: [...subCreate.values, emptyPair()],
          }),
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setSubCreate(null);
              setError(null);
            }}
            className="rounded-md border border-border px-4 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void saveCreateSubRecipe()}
            disabled={saving}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {t("创建并添加")}
          </button>
        </div>
      </div>
    );
  }

  if (draft) {
    const provenance = draft.id ? recipeSourceFor(draft.id) : undefined;
    return (
      <div className="space-y-5">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <BookOpen className="h-4 w-4 text-muted-foreground" />
          {draft.id ? t("编辑配方") : t("新建配方")}
        </h3>
        {provenance ? (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>
              {t("导入来源：{source}", {
                source:
                  provenance.sourceKind === "deeplink"
                    ? t("配方链接")
                    : t("文本内容"),
              })}
              {" · "}
              {t("原始哈希：{hash}", {
                hash: provenance.originalHash.slice(0, 12),
              })}
            </span>
            {provenance.sourceKind === "deeplink" ? (
              <button
                type="button"
                onClick={() => void reinstallFromLink()}
                disabled={saving}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
              >
                {t("检查链接更新")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (!draft.id) return;
                  setReimportId(draft.id);
                  setImportDraft({ deeplink: "", content: "" });
                  setDraft(null);
                  setError(null);
                  setMessage(null);
                }}
                className="rounded-md border border-border px-2 py-0.5 text-[11px]"
              >
                {t("重新导入文本")}
              </button>
            )}
          </div>
        ) : null}

        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm">
            <span>
              {t("标题")} <span className="text-destructive">*</span>
            </span>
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
            <span>
              {t("描述")} <span className="text-destructive">*</span>
            </span>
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
          <p className="text-sm font-medium">
            {t("指令")} <span className="text-destructive">*</span>
          </p>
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
          <p className="text-sm font-medium">{t("初始提示词")}</p>
          <p className="text-xs text-muted-foreground">
            {t("（可选）配方启动时预填的提示词")}
          </p>
          <textarea
            aria-label={t("初始提示词")}
            value={draft.prompt}
            onChange={(event) => updateText({ prompt: event.target.value })}
            rows={3}
            placeholder={t("配方启动时预填的提示词")}
            className="w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
          />
        </div>

        <button
          type="button"
          onClick={() => setAdvancedOpen((previous) => !previous)}
          aria-expanded={advancedOpen}
          aria-label={t("高级选项")}
          className="flex w-full items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-left text-sm"
        >
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${
              advancedOpen ? "" : "-rotate-90"
            }`}
          />
          <span className="font-medium">{t("高级选项")}</span>
          <span className="text-xs text-muted-foreground">
            {t("活动、参数、模型、扩展、响应 schema、子配方")}
          </span>
        </button>

        {advancedOpen ? (
          <>
            <div className="space-y-3 rounded-md border border-border p-3">
              <p className="text-sm font-medium">{t("活动")}</p>
              <label className="block text-sm">
                <span className="text-xs text-muted-foreground">
                  {t("显示在配方聊天窗口顶部的消息，支持 Markdown")}
                </span>
                <textarea
                  aria-label={t("配方消息")}
                  value={draft.message}
                  onChange={(event) =>
                    updateText({ message: event.target.value })
                  }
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

        <div className="space-y-3 rounded-md border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">{t("响应 JSON Schema")}</p>
            <button
              type="button"
              onClick={() => setSchemaOpen((previous) => !previous)}
              className="rounded-md border border-border px-2 py-1 text-xs"
            >
              {schemaOpen ? t("收起编辑器") : t("打开编辑器")}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("使用 JSON Schema 格式定义 AI 响应的期望结构。")}
          </p>
          {schemaOpen ? (
            <textarea
              aria-label={t("响应 JSON Schema")}
              value={draft.jsonSchema}
              onChange={(event) =>
                setDraft({ ...draft, jsonSchema: event.target.value })
              }
              rows={8}
              placeholder={'{\n  "type": "object",\n  "properties": {}\n}'}
              className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
            />
          ) : null}
        </div>

        <div className="space-y-3 rounded-md border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">{t("子配方")}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={openCreateSubRecipe}
                className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs"
              >
                <FilePlus className="h-3.5 w-3.5" />
                {t("创建新子配方")}
              </button>
              <button
                type="button"
                onClick={openAddSubRecipe}
                className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                {t("添加已有")}
              </button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("子配方是可在执行过程中作为工具调用的配方，支持多步工作流和可复用组件。")}
          </p>
          {draft.subRecipes.length ? (
            <ul className="space-y-2">
              {draft.subRecipes.map((sub, index) => (
                <li
                  key={`${sub.name}-${index}`}
                  className="flex items-start justify-between gap-2 rounded-md bg-muted/40 px-2 py-1.5"
                >
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {sub.name}
                      </span>
                      {sub.sequential_when_repeated ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t("顺序执行")}
                        </span>
                      ) : null}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {sub.path}
                    </span>
                    {sub.description ? (
                      <span className="block text-xs text-muted-foreground">
                        {sub.description}
                      </span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={t("编辑子配方 {name}", { name: sub.name })}
                      title={t("编辑")}
                      onClick={() => openEditSubRecipe(index)}
                      className="rounded p-1 text-muted-foreground hover:text-foreground"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("删除子配方 {name}", { name: sub.name })}
                      title={t("删除")}
                      onClick={() => removeSubRecipe(index)}
                      className="rounded p-1 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("还没有子配方。")}</p>
          )}
        </div>
          </>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          {draft.id ? (
            <button
              type="button"
              onClick={() =>
                setDraft({
                  ...draft,
                  id: null,
                  lastModified: null,
                  title: `${draft.title.trim()} ${t("副本")}`,
                })
              }
              className="rounded-md border border-border px-4 py-1.5 text-sm"
            >
              {t("另存为副本")}
            </button>
          ) : null}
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

  const needle = query.trim().toLowerCase();
  const visibleEntries = needle
    ? entries.filter(
        (entry) =>
          (entry.recipe.title ?? "").toLowerCase().includes(needle) ||
          (entry.recipe.description ?? "").toLowerCase().includes(needle),
      )
    : entries;

  const loadedExtensionKeys = new Set(
    extensions.map((item) => extensionKey(item.extension)),
  );

  function missingExtensions(entry: RecipeEntry): string[] {
    return (entry.recipe.extensions ?? [])
      .filter(
        (extension) =>
          extension.type !== "builtin" && extension.type !== "platform",
      )
      .map((extension) => extension.name)
      .filter((name) => !loadedExtensionKeys.has(name));
  }

  const missingByEntry = new Map(
    visibleEntries.map((entry) => [entry.id, missingExtensions(entry)]),
  );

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
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setReimportId(null);
              setImportDraft({ deeplink: "", content: "" });
              setError(null);
              setMessage(null);
            }}
            className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
          >
            <Upload className="h-4 w-4" />
            {t("导入配方")}
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(emptyDraft());
              setError(null);
              setMessage(null);
            }}
            className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
          >
            <Plus className="h-4 w-4" />
            {t("新建配方")}
          </button>
        </div>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索配方…")}
          aria-label={t("搜索配方…")}
          className="w-full rounded-md border border-input bg-background py-1.5 pl-7 pr-2 text-sm"
        />
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : visibleEntries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {query.trim() ? t("未找到配方") : t("还没有配方。")}
        </p>
      ) : (
        <ul className="space-y-2">
          {visibleEntries.map((entry) => (
            <li
              key={entry.id}
              className="rounded-lg border border-border bg-background/60 px-3 py-2.5"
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
                  <button
                    type="button"
                    aria-label={t("复制链接 {name}", {
                      name: entry.recipe.title,
                    })}
                    title={t("复制配方链接")}
                    onClick={() => void copyLink(entry)}
                    className="rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <Link2 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("导出 YAML {name}", {
                      name: entry.recipe.title,
                    })}
                    title={t("导出 YAML")}
                    onClick={() => void exportYaml(entry)}
                    className="rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <Download className="h-3 w-3" />
                  </button>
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
                    aria-label={t("复制配方")}
                    title={t("复制配方")}
                    onClick={() => {
                      setDuplicating(entry);
                      setError(null);
                      setMessage(null);
                    }}
                    className="rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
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
              {(missingByEntry.get(entry.id) ?? []).length > 0 ? (
                <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                  {t("缺少扩展：{names}", {
                    names: (missingByEntry.get(entry.id) ?? []).join("、"),
                  })}
                </p>
              ) : null}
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

      <SessionRenameDialog
        open={duplicating !== null}
        initialTitle={
          duplicating ? `${duplicating.recipe.title} ${t("副本")}` : ""
        }
        heading={t("新建配方")}
        label={t("名称")}
        emptyError={t("名称不能为空")}
        onClose={() => setDuplicating(null)}
        onSubmit={async (name) => {
          if (!duplicating) return;
          await saveRecipe({ ...duplicating.recipe, title: name });
          setMessage(t("配方已保存"));
          await refresh();
        }}
      />
    </div>
  );
}
