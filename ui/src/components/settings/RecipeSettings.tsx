import { useEffect, useState } from "react";
import { BookOpen, MessageSquarePlus, Pencil, Plus, Trash2 } from "lucide-react";
import { useAppStore } from "../../state/store";
import type { RecipeEntry } from "../../recipes";

export interface RecipeSettingsProps {
  onStart?: (recipeId: string) => void;
}

interface Draft {
  id: string | null;
  title: string;
  description: string;
  prompt: string;
}

function emptyDraft(): Draft {
  return { id: null, title: "", description: "", prompt: "" };
}

function draftFrom(entry: RecipeEntry): Draft {
  return {
    id: entry.id,
    title: entry.recipe.title,
    description: entry.recipe.description,
    prompt: entry.recipe.prompt ?? entry.recipe.instructions ?? "",
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function RecipeSettings({ onStart }: RecipeSettingsProps) {
  const listRecipes = useAppStore((state) => state.listRecipes);
  const saveRecipe = useAppStore((state) => state.saveRecipe);
  const deleteRecipe = useAppStore((state) => state.deleteRecipe);

  const [entries, setEntries] = useState<RecipeEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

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
  }, []);

  async function save() {
    if (!draft) return;
    const title = draft.title.trim();
    const prompt = draft.prompt.trim();
    if (!title || !prompt) {
      setError("配方标题和提示词不能为空");
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await saveRecipe(
        {
          title,
          description: draft.description.trim(),
          prompt,
        },
        draft.id ?? undefined,
      );
      setDraft(null);
      setMessage("配方已保存");
      await refresh();
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: RecipeEntry) {
    if (!window.confirm(`删除配方“${entry.recipe.title}”？`)) return;
    setError(null);
    try {
      await deleteRecipe(entry.id);
      setMessage(`已删除配方“${entry.recipe.title}”`);
      await refresh();
    } catch (deleteError) {
      setError(errorMessage(deleteError));
    }
  }

  if (draft) {
    return (
      <div className="space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <BookOpen className="h-4 w-4 text-muted-foreground" />
          {draft.id ? "编辑配方" : "新建配方"}
        </h3>

        <label className="block text-sm">
          <span>标题</span>
          <input
            aria-label="配方标题"
            value={draft.title}
            onChange={(event) =>
              setDraft({ ...draft, title: event.target.value })
            }
            placeholder="例如 代码审查"
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="block text-sm">
          <span>描述</span>
          <input
            aria-label="配方描述"
            value={draft.description}
            onChange={(event) =>
              setDraft({ ...draft, description: event.target.value })
            }
            placeholder="这个配方做什么"
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="block text-sm">
          <span>提示词</span>
          <textarea
            aria-label="配方提示词"
            value={draft.prompt}
            onChange={(event) =>
              setDraft({ ...draft, prompt: event.target.value })
            }
            rows={5}
            placeholder="配方运行时发送给智能体的指令"
            className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>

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
            取消
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            保存配方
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
            配方
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            把常用提示词保存为配方，便于重复使用。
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
          新建配方
        </button>
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">加载中…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">还没有配方。</p>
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
                      定时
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
                      aria-label={`开始对话 ${entry.recipe.title}`}
                      title="用该配方开始新对话"
                      onClick={() => onStart(entry.id)}
                      className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                    >
                      <MessageSquarePlus className="h-3 w-3" />
                      开始对话
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`编辑 ${entry.recipe.title}`}
                    title="编辑"
                    onClick={() => {
                      setDraft(draftFrom(entry));
                      setError(null);
                      setMessage(null);
                    }}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <Pencil className="h-3 w-3" />
                    编辑
                  </button>
                  <button
                    type="button"
                    aria-label={`删除 ${entry.recipe.title}`}
                    title="删除"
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
