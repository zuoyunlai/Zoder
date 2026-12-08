import { useEffect, useState } from "react";
import {
  Copy,
  Download,
  GraduationCap,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useAppStore } from "../../state/store";
import { useT } from "../../i18n";
import { lintSkill, skillMeta, type SkillEntry } from "../../skills";
import { skillUsage } from "../../skillUsage";
import {
  buildSkillsLock,
  compareSkillsLock,
  loadSkillsLock,
  saveSkillsLock,
  skillNameConflict,
  type SkillLockStatus,
} from "../../skillsLock";
import { SessionRenameDialog } from "../SessionRenameDialog";

interface Draft {
  entry: SkillEntry | null;
  name: string;
  description: string;
  content: string;
  global: boolean;
}

function emptyDraft(): Draft {
  return {
    entry: null,
    name: "",
    description: "",
    content: "",
    global: false,
  };
}

function draftFrom(entry: SkillEntry): Draft {
  return {
    entry,
    name: entry.name,
    description: entry.description,
    content: entry.content,
    global: entry.global,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SkillSettings() {
  const t = useT();
  const listSkills = useAppStore((state) => state.listSkills);
  const createSkill = useAppStore((state) => state.createSkill);
  const updateSkill = useAppStore((state) => state.updateSkill);
  const deleteSkill = useAppStore((state) => state.deleteSkill);
  const exportSkill = useAppStore((state) => state.exportSkill);
  const importSkill = useAppStore((state) => state.importSkill);
  const workspace = useAppStore((state) => state.workspace);
  const items = useAppStore((state) => state.items);
  const usageCounts = skillUsage(items);

  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [lockStatus, setLockStatus] = useState<SkillLockStatus[]>([]);
  const [lockExists, setLockExists] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState<{
    data: string;
    global: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [duplicating, setDuplicating] = useState<SkillEntry | null>(null);

  async function refreshLock(entries: SkillEntry[]) {
    if (!workspace) {
      setLockStatus([]);
      setLockExists(false);
      return;
    }
    const lock = await loadSkillsLock(workspace);
    setLockExists(lock !== null);
    setLockStatus(lock ? await compareSkillsLock(entries, lock) : []);
  }

  async function refresh() {
    setLoading(true);
    try {
      const entries = await listSkills();
      setSkills(entries);
      setError(null);
      await refreshLock(entries);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  async function updateLock() {
    if (!workspace) return;
    setLockBusy(true);
    setError(null);
    setMessage(null);
    try {
      const lock = await buildSkillsLock(skills);
      await saveSkillsLock(workspace, lock);
      setLockExists(true);
      setLockStatus(await compareSkillsLock(skills, lock));
      setMessage(t("技能锁已更新"));
    } catch (lockError) {
      setError(errorMessage(lockError));
    } finally {
      setLockBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  const projectSkillCount = skills.filter((skill) => !skill.global).length;
  const lockedCount = lockStatus.filter(
    (status) => status.state === "locked",
  ).length;
  const changedCount = lockStatus.filter(
    (status) => status.state === "changed",
  ).length;
  const missingCount = lockStatus.filter(
    (status) => status.state === "missing",
  ).length;

  async function save() {
    if (!draft) return;
    const name = draft.name.trim();
    const content = draft.content.trim();
    if (!name || !content) {
      setError(t("技能名称和内容不能为空"));
      return;
    }
    if (!draft.entry) {
      const conflict = skillNameConflict(skills, name, draft.global);
      if (conflict) {
        setError(
          t("同名技能已存在于{scope}", {
            scope: conflict.global ? t("全局") : t("工作区"),
          }),
        );
        return;
      }
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      if (draft.entry) {
        await updateSkill(draft.entry, {
          name,
          description: draft.description.trim(),
          content,
        });
      } else {
        await createSkill({
          name,
          description: draft.description.trim(),
          content,
          global: draft.global,
        });
      }
      setDraft(null);
      setMessage(t("技能已保存"));
      await refresh();
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: SkillEntry) {
    if (!window.confirm(t("删除技能“{name}”？", { name: entry.name }))) return;
    setError(null);
    try {
      await deleteSkill(entry);
      setMessage(t("已删除技能“{name}”", { name: entry.name }));
      await refresh();
    } catch (deleteError) {
      setError(errorMessage(deleteError));
    }
  }

  async function exportOne(entry: SkillEntry) {
    setError(null);
    try {
      const exported = await exportSkill(entry);
      await navigator.clipboard.writeText(exported.json);
      setMessage(t("已复制技能 JSON（{name}）", { name: exported.filename }));
    } catch (exportError) {
      setError(errorMessage(exportError));
    }
  }

  async function runImport() {
    if (!importing) return;
    if (!importing.data.trim()) {
      setError(t("请粘贴技能 JSON 或选择文件"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const count = await importSkill(importing.data, importing.global);
      setImporting(null);
      setMessage(t("已导入 {count} 个技能", { count }));
      await refresh();
    } catch (importError) {
      setError(errorMessage(importError));
    } finally {
      setBusy(false);
    }
  }

  if (importing) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Upload className="h-4 w-4 text-muted-foreground" />
            {t("导入技能")}
          </h3>
          <button
            type="button"
            aria-label={t("关闭")}
            onClick={() => {
              setImporting(null);
              setError(null);
            }}
            className="rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("选择技能 JSON 文件，或直接粘贴导出内容。")}
        </p>
        <input
          type="file"
          accept=".json,application/json"
          aria-label={t("选择技能文件")}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            void file
              .text()
              .then((text) => setImporting({ ...importing, data: text }));
          }}
        />
        <textarea
          aria-label={t("技能 JSON")}
          value={importing.data}
          onChange={(event) =>
            setImporting({ ...importing, data: event.target.value })
          }
          rows={8}
          placeholder="{ … }"
          className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
        />
        <label className="block text-sm">
          <span>{t("导入到")}</span>
          <select
            aria-label={t("导入到")}
            value={importing.global ? "global" : "project"}
            onChange={(event) =>
              setImporting({
                ...importing,
                global: event.target.value === "global",
              })
            }
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          >
            <option value="project">{t("当前工作区")}</option>
            <option value="global">{t("全局")}</option>
          </select>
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
              setImporting(null);
              setError(null);
            }}
            className="rounded-md border border-border px-4 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void runImport()}
            disabled={busy}
            className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {busy ? t("导入中…") : t("导入")}
          </button>
        </div>
      </div>
    );
  }

  if (draft) {
    const lintIssues = lintSkill(draft);
    return (
      <div className="space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <GraduationCap className="h-4 w-4 text-muted-foreground" />
          {draft.entry ? t("编辑技能") : t("新建技能")}
        </h3>

        <label className="block text-sm">
          <span>{t("名称")}</span>
          <input
            aria-label={t("技能名称")}
            value={draft.name}
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
            placeholder={t("例如 代码审查")}
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="block text-sm">
          <span>{t("描述")}</span>
          <input
            aria-label={t("技能描述")}
            value={draft.description}
            onChange={(event) =>
              setDraft({ ...draft, description: event.target.value })
            }
            placeholder={t("这个技能何时使用")}
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="block text-sm">
          <span>{t("内容")}</span>
          <textarea
            aria-label={t("技能内容")}
            value={draft.content}
            onChange={(event) =>
              setDraft({ ...draft, content: event.target.value })
            }
            rows={8}
            placeholder={t("技能说明与步骤（Markdown）")}
            className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        {lintIssues.length > 0 ? (
          <ul
            aria-label={t("技能检查")}
            className="space-y-1 text-[11px] text-muted-foreground"
          >
            {lintIssues.map((issue) => (
              <li
                key={`${issue.field}-${issue.message}`}
                className={
                  issue.level === "error" ? "text-destructive" : undefined
                }
              >
                {t(issue.message)}
              </li>
            ))}
          </ul>
        ) : null}
        {draft.entry === null ? (
          <label className="block text-sm">
            <span>{t("保存位置")}</span>
            <select
              aria-label={t("保存位置")}
              value={draft.global ? "global" : "project"}
              onChange={(event) =>
                setDraft({ ...draft, global: event.target.value === "global" })
              }
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            >
              <option value="project">{t("当前工作区")}</option>
              <option value="global">{t("全局")}</option>
            </select>
          </label>
        ) : null}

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
            {t("保存技能")}
          </button>
        </div>
      </div>
    );
  }

  const needle = query.trim().toLowerCase();
  const visibleSkills = needle
    ? skills.filter(
        (skill) =>
          skill.name.toLowerCase().includes(needle) ||
          (skill.description ?? "").toLowerCase().includes(needle),
      )
    : skills;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <GraduationCap className="h-4 w-4 text-muted-foreground" />
            {t("技能")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("技能会在相关任务中作为提示词加载，可保存到当前工作区或全局。")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setImporting({ data: "", global: false });
              setError(null);
              setMessage(null);
            }}
            className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
          >
            <Upload className="h-4 w-4" />
            {t("导入技能")}
          </button>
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
            {t("新建技能")}
          </button>
        </div>
      </div>

      <div className="rounded-md border border-border p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-medium">
            <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground" />
            {t("技能锁")}
          </span>
          <button
            type="button"
            onClick={() => void updateLock()}
            disabled={lockBusy || projectSkillCount === 0}
            className="rounded-md border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
          >
            {lockBusy ? t("更新中…") : t("更新技能锁")}
          </button>
        </div>
        <p className="mt-1 text-muted-foreground">
          {lockExists
            ? t("已锁定 {locked}/{total} 个项目技能", {
                locked: lockedCount,
                total: projectSkillCount,
              })
            : t("尚未锁定项目技能。")}
        </p>
        {changedCount > 0 ? (
          <p className="text-amber-600 dark:text-amber-400">
            {t("{count} 个技能已修改", { count: changedCount })}
          </p>
        ) : null}
        {missingCount > 0 ? (
          <p className="text-amber-600 dark:text-amber-400">
            {t("{count} 个锁定技能已缺失", { count: missingCount })}
          </p>
        ) : null}
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索技能…")}
          aria-label={t("搜索技能…")}
          className="w-full rounded-md border border-input bg-background py-1.5 pl-7 pr-2 text-sm"
        />
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : visibleSkills.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {query.trim() ? t("未找到技能") : t("还没有技能。")}
        </p>
      ) : (
        <ul className="space-y-2">
          {visibleSkills.map((skill) => {
            const meta = skillMeta(skill);
            return (
            <li
              key={skill.path}
              className="rounded-lg border border-border px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {skill.name}
                  </span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {skill.global ? t("全局") : t("工作区")}
                  </span>
                  {!skill.writable ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("只读")}
                    </span>
                  ) : null}
                  {!meta.userInvocable ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("不在 / 菜单")}
                    </span>
                  ) : null}
                  {!meta.modelInvocable ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("仅手动调用")}
                    </span>
                  ) : null}
                  {meta.allowedTools.length > 0 ? (
                    <span
                      className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      title={meta.allowedTools.join("\n")}
                    >
                      {t("工具受限")}
                    </span>
                  ) : null}
                  {(usageCounts.get(skill.name) ?? 0) > 0 ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("本会话触发 {count} 次", {
                        count: usageCounts.get(skill.name) ?? 0,
                      })}
                    </span>
                  ) : null}
                </span>
                {skill.writable ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={t("复制技能")}
                      title={t("复制技能")}
                      onClick={() => {
                        setDuplicating(skill);
                        setError(null);
                        setMessage(null);
                      }}
                      className="rounded-md border border-border px-2 py-1 text-xs"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("导出 {name}", { name: skill.name })}
                      title={t("导出 JSON")}
                      onClick={() => void exportOne(skill)}
                      className="rounded-md border border-border px-2 py-1 text-xs"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("编辑 {name}", { name: skill.name })}
                      title={t("编辑")}
                      onClick={() => {
                        setDraft(draftFrom(skill));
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
                      aria-label={t("删除 {name}", { name: skill.name })}
                      title={t("删除")}
                      onClick={() => void remove(skill)}
                      className="rounded-md border border-border px-2 py-1 text-xs text-destructive"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </span>
                ) : null}
              </div>
              {skill.description ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {skill.description}
                </p>
              ) : null}
              {meta.argumentHint ? (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t("参数提示：{hint}", { hint: meta.argumentHint })}
                </p>
              ) : null}
            </li>
            );
          })}
        </ul>
      )}

      <p className="text-[11px] text-muted-foreground">
        {t(
          "user-invocable、disable-model-invocation、paths 已由后端执行；allowed-tools、model、context 等仍只保存。",
        )}
      </p>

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
          duplicating ? `${duplicating.name} ${t("副本")}` : ""
        }
        heading={t("新建技能")}
        label={t("名称")}
        emptyError={t("名称不能为空")}
        onClose={() => setDuplicating(null)}
        onSubmit={async (name) => {
          if (!duplicating) return;
          await createSkill({
            name,
            description: duplicating.description,
            content: duplicating.content,
            global: duplicating.global,
          });
          setMessage(t("技能已保存"));
          await refresh();
        }}
      />
    </div>
  );
}
