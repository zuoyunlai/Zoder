import { FilePlus, Plus } from "lucide-react";
import { useT } from "../../i18n";
import type { RecipeEntry } from "../../recipes";
import {
  emptyPair,
  type SubCreateDraft,
  type SubDraft,
} from "./recipeDraft";

interface ValuePair {
  name: string;
  value: string;
}

function ValuePairsEditor({
  values,
  onChange,
}: {
  values: ValuePair[];
  onChange: (values: ValuePair[]) => void;
}) {
  const t = useT();
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t("预配置值")}</p>
      {values.map((pair, index) => (
        <div key={index} className="flex gap-2">
          <input
            aria-label={t("子配方值名 {index}", { index: index + 1 })}
            value={pair.name}
            onChange={(event) =>
              onChange(
                values.map((item, current) =>
                  current === index
                    ? { ...item, name: event.target.value }
                    : item,
                ),
              )
            }
            placeholder={t("参数名")}
            className="w-full rounded-md border border-input bg-background p-2 text-sm"
          />
          <input
            aria-label={t("子配方值 {index}", { index: index + 1 })}
            value={pair.value}
            onChange={(event) =>
              onChange(
                values.map((item, current) =>
                  current === index
                    ? { ...item, value: event.target.value }
                    : item,
                ),
              )
            }
            placeholder={t("值")}
            className="w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...values, emptyPair()])}
        className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
      >
        <Plus className="h-4 w-4" />
        {t("添加值")}
      </button>
    </div>
  );
}

export interface SubrecipeDraftViewProps {
  subDraft: SubDraft;
  currentRecipeId?: string | null;
  entries: RecipeEntry[];
  error: string | null;
  onChange: (next: SubDraft) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

export function SubrecipeDraftView({
  subDraft,
  currentRecipeId,
  entries,
  error,
  onChange,
  onCancel,
  onConfirm,
}: SubrecipeDraftViewProps) {
  const t = useT();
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
              onChange({ ...subDraft, name: event.target.value })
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
              onChange({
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
              .filter((entry) => entry.id !== currentRecipeId)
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
            onChange({ ...subDraft, path: event.target.value })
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
            onChange({ ...subDraft, description: event.target.value })
          }
          className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={subDraft.sequential}
          onChange={(event) =>
            onChange({ ...subDraft, sequential: event.target.checked })
          }
        />
        {t("重复调用时顺序执行")}
      </label>
      <ValuePairsEditor
        values={subDraft.values}
        onChange={(values) => onChange({ ...subDraft, values })}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-border px-4 py-1.5 text-sm"
        >
          {t("取消")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground"
        >
          {t("确定")}
        </button>
      </div>
    </div>
  );
}

export interface SubrecipeCreateViewProps {
  subCreate: SubCreateDraft;
  error: string | null;
  saving: boolean;
  onChange: (next: SubCreateDraft) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

export function SubrecipeCreateView({
  subCreate,
  error,
  saving,
  onChange,
  onCancel,
  onConfirm,
}: SubrecipeCreateViewProps) {
  const t = useT();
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
              onChange({ ...subCreate, name: event.target.value })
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
              onChange({ ...subCreate, title: event.target.value })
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
            onChange({ ...subCreate, description: event.target.value })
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
            onChange({ ...subCreate, instructions: event.target.value })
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
            onChange({ ...subCreate, toolDescription: event.target.value })
          }
          className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={subCreate.sequential}
          onChange={(event) =>
            onChange({ ...subCreate, sequential: event.target.checked })
          }
        />
        {t("重复调用时顺序执行")}
      </label>
      <ValuePairsEditor
        values={subCreate.values}
        onChange={(values) => onChange({ ...subCreate, values })}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-border px-4 py-1.5 text-sm"
        >
          {t("取消")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={saving}
          className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          {t("创建并添加")}
        </button>
      </div>
    </div>
  );
}
