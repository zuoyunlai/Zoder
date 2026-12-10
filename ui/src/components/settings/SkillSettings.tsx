import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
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
import { getPlatformCapabilities } from "../../platform/policy";
import { BUILTIN_SKILL_COLLECTION } from "../../builtinSkillCollection";
import { useCapability } from "../../backendCapabilities";
import { useT } from "../../i18n";
import { lintSkill, skillMeta, type SkillEntry } from "../../skills";
import { missingToolNames } from "../../toolCoverage";
import { skillLayer, skillLayerKey } from "../../skillLayers";
import { skillUsage } from "../../skillUsage";
import { loadSkillUsage, totalFor } from "../../skillUsageStore";
import {
  buildSkillsLock,
  compareSkillsLock,
  loadSkillsLock,
  recordSkillLock,
  recordSkillLocks,
  removeSkillLock,
  replaceSkillsLock,
  skillNameConflict,
  type SkillLockStatus,
} from "../../skillsLock";
import { SessionRenameDialog } from "../SessionRenameDialog";
import { UnsupportedNotice } from "../UnsupportedNotice";
import { runSkillProbe, type SkillProbeVerdict } from "../../skillProbe";

const DEFAULT_PROBE_PROMPT =
  "帮我实现一个新功能：给设置页增加一个导出按钮，直接开始写。";

const PROBE_VERDICT_LABEL: Record<SkillProbeVerdict, string> = {
  "before-code": "写代码前加载",
  "after-code": "写代码后加载",
  missed: "未加载",
  timeout: "超时",
};

function configOptionValue(options: unknown, id: string): string | undefined {
  if (!Array.isArray(options)) return undefined;
  const found = options.find(
    (option) =>
      typeof option === "object" &&
      option !== null &&
      (option as { id?: string }).id === id,
  ) as { currentValue?: string } | undefined;
  return found?.currentValue;
}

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

function normalizedPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/");
}

function isInsideWorkspace(path: string, workspace: string): boolean {
  const root = normalizedPath(workspace).toLowerCase();
  const target = normalizedPath(path).toLowerCase();
  return target === root || target.startsWith(`${root}/`);
}

interface CollectionCache {
  text: string;
  savedAt: string;
}

function collectionCacheKey(url: string): string {
  return `zoder.skillCollection.${url}`;
}

function loadCollectionCache(url: string): CollectionCache | null {
  try {
    const raw = localStorage.getItem(collectionCacheKey(url));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CollectionCache>;
    if (typeof parsed.text !== "string" || typeof parsed.savedAt !== "string") {
      return null;
    }
    return { text: parsed.text, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

function saveCollectionCache(url: string, text: string): void {
  try {
    localStorage.setItem(
      collectionCacheKey(url),
      JSON.stringify({ text, savedAt: new Date().toISOString() }),
    );
  } catch {
    // A full or disabled localStorage must not block the download.
  }
}

export function SkillSettings() {
  const t = useT();
  const listSkills = useAppStore((state) => state.listSkills);
  const listSkillLayers = useAppStore((state) => state.listSkillLayers);
  const createSkill = useAppStore((state) => state.createSkill);
  const updateSkill = useAppStore((state) => state.updateSkill);
  const deleteSkill = useAppStore((state) => state.deleteSkill);
  const exportSkill = useAppStore((state) => state.exportSkill);
  const importSkill = useAppStore((state) => state.importSkill);
  const workspace = useAppStore((state) => state.workspace);
  const items = useAppStore((state) => state.items);
  const configOptions = useAppStore((state) => state.configOptions);
  const currentId = useAppStore((state) => state.currentId);
  const listTools = useAppStore((state) => state.listTools);
  const disabled = useCapability("skills") === "off";
  const usageCounts = skillUsage(items);
  const [usageTotals, setUsageTotals] = useState(() => loadSkillUsage());
  const [toolNames, setToolNames] = useState<Set<string> | null>(null);
  const [unusedOnly, setUnusedOnly] = useState(false);

  useEffect(() => {
    setUsageTotals(loadSkillUsage());
  }, [items]);

  useEffect(() => {
    let cancelled = false;
    setToolNames(null);
    if (disabled) return;
    if (!currentId) return;
    void listTools(currentId)
      .then((tools) => {
        if (cancelled) return;
        setToolNames(
          tools.length > 0 ? new Set(tools.map((tool) => tool.name)) : null,
        );
      })
      .catch(() => {
        if (!cancelled) setToolNames(null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentId, listTools, disabled]);

  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [layers, setLayers] = useState<SkillEntry[]>([]);
  const [lockStatus, setLockStatus] = useState<SkillLockStatus[]>([]);
  const [lockExists, setLockExists] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [collectionUrl, setCollectionUrl] = useState("");
  const [fetching, setFetching] = useState(false);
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
  const [probePrompt, setProbePrompt] = useState(() => t(DEFAULT_PROBE_PROMPT));
  const [probeState, setProbeState] = useState<
    "idle" | "running" | "done" | "cancelled" | "failed"
  >("idle");
  const [probeVerdict, setProbeVerdict] = useState<SkillProbeVerdict | null>(
    null,
  );
  const [probeError, setProbeError] = useState<string | null>(null);
  const activeProbe = useRef<string | null>(null);
  const probeCancelled = useRef(false);
  const draftKey = draft
    ? (draft.entry?.path ?? draft.entry?.name ?? "new")
    : null;

  useEffect(() => {
    return () => {
      const probeId = activeProbe.current;
      if (!probeId) return;
      activeProbe.current = null;
      void invoke("stop_skill_probe", { probeId });
    };
  }, []);

  useEffect(() => {
    const probeId = activeProbe.current;
    if (probeId) {
      activeProbe.current = null;
      void invoke("stop_skill_probe", { probeId });
    }
    setProbeState("idle");
    setProbeVerdict(null);
    setProbeError(null);
  }, [draftKey]);

  async function startProbe() {
    if (!draft) return;
    const name = draft.name.trim();
    const content = draft.content.trim();
    if (!name || !content) {
      setError(t("技能名称和内容不能为空"));
      return;
    }
    setError(null);
    setProbeError(null);
    setProbeVerdict(null);
    setProbeState("running");
    probeCancelled.current = false;
    let probeId: string | null = null;
    try {
      const session = await invoke<{
        probeId: string;
        acpUrl: string;
        ticket: string;
        cwd: string;
        timeoutSecs: number;
      }>("start_skill_probe", {
        request: {
          name,
          description: draft.description.trim(),
          content,
          provider: configOptionValue(configOptions, "provider"),
          model: configOptionValue(configOptions, "model"),
        },
      });
      probeId = session.probeId;
      if (probeCancelled.current) {
        setProbeState("cancelled");
        return;
      }
      activeProbe.current = probeId;
      const result = await runSkillProbe({
        acpUrl: session.acpUrl,
        ticket: session.ticket,
        cwd: session.cwd,
        prompt: probePrompt,
        skillName: name,
        timeoutMs: session.timeoutSecs * 1000,
      });
      if (activeProbe.current !== probeId) return;
      setProbeVerdict(result.verdict);
      setProbeState("done");
    } catch (probeFailure) {
      if (probeCancelled.current) return;
      if (activeProbe.current === probeId) {
        setProbeError(errorMessage(probeFailure));
        setProbeState("failed");
      }
    } finally {
      if (probeId) {
        await invoke("stop_skill_probe", { probeId }).catch(() => {});
      }
      if (activeProbe.current === probeId) activeProbe.current = null;
    }
  }

  async function cancelProbe() {
    probeCancelled.current = true;
    const probeId = activeProbe.current;
    if (!probeId) {
      setProbeState("cancelled");
      return;
    }
    activeProbe.current = null;
    setProbeState("cancelled");
    await invoke("stop_skill_probe", { probeId }).catch(() => {});
  }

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
      try {
        setLayers(await listSkillLayers());
      } catch {
        setLayers(entries);
      }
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
      const entries = await listSkills();
      setSkills(entries);
      const previous = await loadSkillsLock(workspace);
      const lock = await buildSkillsLock(entries, previous ?? undefined);
      await replaceSkillsLock(workspace, lock);
      setLockExists(true);
      setLockStatus(await compareSkillsLock(entries, lock));
      setMessage(t("技能锁已更新"));
    } catch (lockError) {
      setError(errorMessage(lockError));
    } finally {
      setLockBusy(false);
    }
  }

  useEffect(() => {
    if (disabled) return;
    void refresh();
  }, [disabled]);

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
    const changedLock =
      draft.entry && !draft.entry.global
        ? lockStatus.find((status) => status.name === draft.entry?.name)
        : undefined;
    if (changedLock?.state === "changed") {
      if (
        !window.confirm(
          t("技能“{name}”已被外部修改。继续保存会覆盖这些改动。", {
            name: draft.entry?.name ?? name,
          }),
        )
      ) {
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
      const entries = await listSkills();
      let lockError: unknown = null;
      if (workspace) {
        try {
          const saved = entries.find(
            (entry) => entry.name === name && !entry.global,
          );
          if (saved) {
            if (draft.entry) {
              await recordSkillLock(workspace, saved);
            } else {
              await recordSkillLock(workspace, saved, "create");
            }
          }
          if (
            draft.entry &&
            !draft.entry.global &&
            draft.entry.name !== name
          ) {
            await removeSkillLock(workspace, draft.entry.name);
          }
        } catch (error) {
          lockError = error;
        }
      }
      setSkills(entries);
      await refreshLock(entries);
      setDraft(null);
      setMessage(t("技能已保存"));
      if (lockError) {
        setError(
          t("技能已保存，但技能锁更新失败：{error}", {
            error: errorMessage(lockError),
          }),
        );
      }
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: SkillEntry) {
    const changedLock = lockStatus.find((status) => status.name === entry.name);
    const question =
      !entry.global && changedLock?.state === "changed"
        ? t("技能“{name}”已被外部修改。删除会一并丢失这些改动，仍要删除吗？", {
            name: entry.name,
          })
        : t("删除技能“{name}”？", { name: entry.name });
    if (!window.confirm(question)) return;
    setError(null);
    try {
      await deleteSkill(entry);
      let lockError: unknown = null;
      if (workspace && !entry.global) {
        try {
          await removeSkillLock(workspace, entry.name);
        } catch (error) {
          lockError = error;
        }
      }
      await refresh();
      setMessage(t("已删除技能“{name}”", { name: entry.name }));
      if (lockError) {
        setError(
          t("技能已删除，但技能锁更新失败：{error}", {
            error: errorMessage(lockError),
          }),
        );
      }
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

  async function fetchCollection() {
    const url = collectionUrl.trim();
    if (!url) return;
    if (!getPlatformCapabilities().desktop) {
      setError(t("仅桌面版支持从 URL 导入"));
      return;
    }
    setFetching(true);
    setError(null);
    try {
      const text = await invoke<string>("fetch_skill_collection", { url });
      saveCollectionCache(url, text);
      setImporting((current) => (current ? { ...current, data: text } : current));
    } catch (fetchError) {
      const cached = loadCollectionCache(url);
      if (
        cached &&
        window.confirm(
          t("下载失败：{error}。是否使用上次缓存的合集？", {
            error: errorMessage(fetchError),
          }),
        )
      ) {
        setImporting((current) =>
          current ? { ...current, data: cached.text } : current,
        );
        setMessage(
          t("已载入上次缓存的合集（{time}）", {
            time: new Date(cached.savedAt).toLocaleString(),
          }),
        );
      } else {
        setError(errorMessage(fetchError));
      }
    } finally {
      setFetching(false);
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
      const imported = await importSkill(importing.data, importing.global);
      const invalid = imported.find((entry) =>
        importing.global
          ? !entry.global
          : entry.global ||
            (workspace ? !isInsideWorkspace(entry.path, workspace) : false),
      );
      let lockError: unknown = null;
      if (!invalid && workspace && !importing.global) {
        try {
          await recordSkillLocks(
            workspace,
            imported,
            collectionUrl.trim() || "import",
          );
        } catch (error) {
          lockError = error;
        }
      }
      setImporting(null);
      setMessage(t("已导入 {count} 个技能", { count: imported.length }));
      await refresh();
      if (invalid) {
        setError(
          t("导入返回了工作区外的技能路径：{path}", { path: invalid.path }),
        );
      } else if (lockError) {
        setError(
          t("已导入技能，但技能锁更新失败：{error}", {
            error: errorMessage(lockError),
          }),
        );
      }
    } catch (importError) {
      setError(errorMessage(importError));
    } finally {
      setBusy(false);
    }
  }

  if (disabled) {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <GraduationCap className="h-4 w-4 text-muted-foreground" />
            {t("技能")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("技能会在相关任务中作为提示词加载，可保存到当前工作区或全局。")}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t(
              "同名技能按 项目 → 插件 → 全局 → 内置 的优先级加载；列表只显示生效的一份。",
            )}
          </p>
        </div>
        <UnsupportedNotice capability="skills" />
      </div>
    );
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
        <div className="flex gap-2">
          <input
            aria-label={t("技能合集地址")}
            value={collectionUrl}
            onChange={(event) => setCollectionUrl(event.target.value)}
            placeholder="https://example.com/skills.json"
            className="min-w-0 flex-1 rounded-md border border-input bg-background p-2 text-xs"
          />
          <button
            type="button"
            onClick={() => void fetchCollection()}
            disabled={fetching || !collectionUrl.trim()}
            className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {fetching ? t("下载中…") : t("从 URL 导入")}
          </button>
          <button
            type="button"
            onClick={() => {
              setImporting({ ...importing, data: BUILTIN_SKILL_COLLECTION });
              setError(null);
              setMessage(t("已载入内置示例技能"));
            }}
            className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm"
          >
            {t("内置示例")}
          </button>
        </div>
        <input
          type="file"
          accept=".json,application/json"
          aria-label={t("选择技能文件")}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            void file
              .text()
              .then((text) =>
                setImporting((previous) =>
                  previous ? { ...previous, data: text } : previous,
                ),
              );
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
        {message ? (
          <p className="text-sm text-muted-foreground">{message}</p>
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
    const changedLock =
      draft.entry && !draft.entry.global
        ? lockStatus.find((status) => status.name === draft.entry?.name)
        : undefined;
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
        <div className="rounded-md border border-border p-3 text-xs">
          <p className="font-medium">{t("测试触发")}</p>
          <label className="mt-2 block">
            <span className="text-muted-foreground">{t("测试提示词")}</span>
            <textarea
              aria-label={t("测试提示词")}
              value={probePrompt}
              onChange={(event) => setProbePrompt(event.target.value)}
              rows={2}
              className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-muted-foreground">
              {t("用与技能描述相符的任务测试；默认提示词只是示例。")}
            </p>
          </label>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void startProbe()}
              disabled={probeState === "running"}
              className="rounded-md border border-border px-3 py-1 text-xs disabled:opacity-50"
            >
              {t("开始测试")}
            </button>
            {probeState === "running" ? (
              <button
                type="button"
                onClick={() => void cancelProbe()}
                className="rounded-md border border-border px-3 py-1 text-xs"
              >
                {t("取消测试")}
              </button>
            ) : null}
            {probeState === "running" ? (
              <span className="text-muted-foreground">{t("测试运行中…")}</span>
            ) : null}
          </div>
          {probeState === "done" && probeVerdict ? (
            <p className="mt-2 font-medium">
              {t(PROBE_VERDICT_LABEL[probeVerdict])}
            </p>
          ) : null}
          {probeState === "cancelled" ? (
            <p className="mt-2 text-muted-foreground">{t("已取消")}</p>
          ) : null}
          {probeState === "failed" ? (
            <p role="alert" className="mt-2 text-destructive">
              {t("测试失败：{error}", { error: probeError ?? "" })}
            </p>
          ) : null}
        </div>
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
        {changedLock?.state === "changed" ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs">
            <p className="text-muted-foreground">
              {t("该技能在技能锁之外被修改过。保存会覆盖这些改动。")}
            </p>
            <button
              type="button"
              onClick={() => {
                const entry = draft.entry;
                if (!entry) return;
                setDuplicating({
                  ...entry,
                  name: draft.name.trim() || entry.name,
                  description: draft.description.trim(),
                  content: draft.content.trim(),
                });
                setDraft(null);
              }}
              className="mt-2 rounded-md border border-border px-3 py-1 text-xs"
            >
              {t("另存为副本")}
            </button>
          </div>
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
  const unusedCount = skills.filter(
    (skill) => totalFor(usageTotals, skill.name) === 0,
  ).length;
  const visibleSkills = (needle
    ? skills.filter(
        (skill) =>
          skill.name.toLowerCase().includes(needle) ||
          (skill.description ?? "").toLowerCase().includes(needle),
      )
    : skills
  ).filter(
    (skill) => !unusedOnly || totalFor(usageTotals, skill.name) === 0,
  );
  const shadowedSkills = layers.filter(
    (entry) => entry.properties?.shadowed === true,
  );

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
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t(
              "同名技能按 项目 → 插件 → 全局 → 内置 的优先级加载；列表只显示生效的一份。",
            )}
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
        <p className="mt-1 text-[11px] text-muted-foreground">
          {t(
            "新建、编辑或导入项目技能时会自动记录哈希；修改后的技能在编辑或删除前会先确认。",
          )}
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

      {skills.length > 0 ? (
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>
            {t("共 {total} 个技能，{unused} 个从未使用", {
              total: skills.length,
              unused: unusedCount,
            })}
          </span>
          <button
            type="button"
            onClick={() => setUnusedOnly((value) => !value)}
            className="rounded-md border border-border px-2 py-1"
          >
            {unusedOnly ? t("显示全部") : t("只看未使用")}
          </button>
        </div>
      ) : null}

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : visibleSkills.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {query.trim()
            ? t("未找到技能")
            : unusedOnly
              ? t("所有技能都至少用过一次")
              : t("还没有技能。")}
        </p>
      ) : (
        <ul className="space-y-2">
          {visibleSkills.map((skill) => {
            const meta = skillMeta(skill);
            const layer = skillLayer(skill);
            const missingTools = missingToolNames(
              meta.allowedTools,
              toolNames,
            );
            return (
            <li
              key={skill.path}
              className="rounded-lg border border-border bg-background/60 px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {skill.name}
                  </span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {t(skillLayerKey(layer))}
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
                  {missingTools.length > 0 ? (
                    <span
                      className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400"
                      title={missingTools.join("\n")}
                    >
                      {t("工具不可用：{names}", {
                        names: missingTools.join("、"),
                      })}
                    </span>
                  ) : null}
                  {(usageCounts.get(skill.name) ?? 0) > 0 ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("本会话触发 {count} 次", {
                        count: usageCounts.get(skill.name) ?? 0,
                      })}
                    </span>
                  ) : null}
                  {totalFor(usageTotals, skill.name) > 0 ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("累计 {count} 次", {
                        count: totalFor(usageTotals, skill.name),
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

      {shadowedSkills.length ? (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">
            {t("被覆盖的技能（{count}）", { count: shadowedSkills.length })}
          </h4>
          <ul className="space-y-1">
            {shadowedSkills.map((skill) => (
              <li
                key={skill.path}
                className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-1.5 text-xs"
              >
                <span className="truncate">{skill.name}</span>
                <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                  <span>{t(skillLayerKey(skillLayer(skill)))}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                    {t("被覆盖")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="text-[11px] text-muted-foreground">
        {t(
          "user-invocable、disable-model-invocation、paths、allowed-tools、model、effort、context: fork、agent 已由后端执行。",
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
          const entries = await listSkills();
          if (workspace && !duplicating.global) {
            const saved = entries.find(
              (entry) => entry.name === name && !entry.global,
            );
            if (saved) {
              try {
                await recordSkillLock(workspace, saved, "duplicate");
              } catch (error) {
                setError(
                  t("技能已保存，但技能锁更新失败：{error}", {
                    error: errorMessage(error),
                  }),
                );
              }
            }
          }
          setSkills(entries);
          await refreshLock(entries);
          setMessage(t("技能已保存"));
        }}
      />
    </div>
  );
}
