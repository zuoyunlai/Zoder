import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";
import { errorText as errorMessage } from "../errors";
import { listBackends } from "../backendAdmin";
import {
  backendLabel,
  isAcpBackendProfile,
  isTrustedBackend,
} from "../backendProfiles";
import { useAppStore } from "../state/store";
import {
  ROLE_LABEL_KEYS,
  loadTemplates,
  deleteCustomTemplate,
  saveCustomTemplate,
  type CollaborationIsolation,
  type CollaborationTemplate,
} from "../collaboration";

interface BackendOption {
  id: string;
  name: string;
}

export interface CollaborationDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * New-thread collaboration template entry (R4-1). The user explicitly selects
 * a backend for every stage; the dialog never auto-assigns one. Starting runs
 * in the background through the store action and closes so the stage session
 * and its approvals are visible in the main chat.
 */
export function CollaborationDialog({
  open,
  onClose,
}: CollaborationDialogProps) {
  const t = useT();
  const [backends, setBackends] = useState<BackendOption[]>([]);
  const [templates, setTemplates] = useState<CollaborationTemplate[]>(() =>
    loadTemplates(),
  );
  const [selectedTemplateId, setSelectedTemplateId] = useState(
    () => loadTemplates()[0]?.id ?? "",
  );
  const [task, setTask] = useState("");
  const [backendIds, setBackendIds] = useState<string[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [isolation, setIsolation] = useState<CollaborationIsolation>("worktree");
  const [saveName, setSaveName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const firstFieldRef = useRef<HTMLTextAreaElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const template =
    templates.find((item) => item.id === selectedTemplateId) ?? templates[0];

  useShortcutScope("dialog", {
    onEscape: onClose,
    isEnabled: () => open,
  });

  useEffect(() => {
    if (!open) return;
    setTask("");
    setError(null);
    setNotice(null);
    setSaveName("");
    const loaded = loadTemplates();
    setTemplates(loaded);
    const next = loaded[0];
    setSelectedTemplateId(next?.id ?? "");
    setBackendIds(next?.stages.map((stage) => stage.backendId ?? "") ?? []);
    setModels(next?.stages.map((stage) => stage.model ?? "") ?? []);
    setIsolation(next?.isolation ?? "worktree");
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    firstFieldRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open || !isTauri()) return;
    let cancelled = false;
    void listBackends()
      .then((list) => {
        if (cancelled) return;
        const options = (list.profiles ?? [])
          .filter(
            (profile) =>
              isAcpBackendProfile(profile) &&
              isTrustedBackend(profile) &&
              profile.transport.kind !== "ssh",
          )
          .map((profile) => ({
            id: profile.id,
            name: backendLabel(profile, t),
          }));
        setBackends(options);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open || !template) return null;

  function selectTemplate(id: string) {
    const next = templates.find((item) => item.id === id);
    if (!next) return;
    setSelectedTemplateId(id);
    setBackendIds(next.stages.map((stage) => stage.backendId ?? ""));
    setModels(next.stages.map((stage) => stage.model ?? ""));
    setIsolation(next.isolation);
    setError(null);
    setNotice(null);
  }

  function saveTemplate() {
    if (!template) return;
    const result = saveCustomTemplate({
      name: saveName,
      isolation,
      stages: template.stages.map((stage, index) => ({
        ...stage,
        backendId: backendIds[index] || undefined,
        model: models[index]?.trim() || undefined,
      })),
    });
    if (!result.ok) {
      setError(
        result.reason === "size"
          ? t("模板超过大小上限")
          : result.reason === "name"
            ? t("请输入模板名称")
            : t("模板至少需要一个阶段"),
      );
      return;
    }
    const loaded = loadTemplates();
    setTemplates(loaded);
    setSelectedTemplateId(result.template.id);
    setSaveName("");
    setNotice(t("模板已保存"));
    setError(null);
  }

  function removeTemplate() {
    if (!template || template.builtin) return;
    deleteCustomTemplate(template.id);
    const loaded = loadTemplates();
    setTemplates(loaded);
    const next = loaded[0];
    setSelectedTemplateId(next?.id ?? "");
    setBackendIds(next?.stages.map((stage) => stage.backendId ?? "") ?? []);
    setModels(next?.stages.map((stage) => stage.model ?? "") ?? []);
    setSaveName("");
    setNotice(t("模板已删除"));
  }

  async function start() {
    if (!template) return;
    if (!task.trim()) {
      setError(t("请输入协作任务"));
      return;
    }
    if (template.stages.some((_, index) => !backendIds[index])) {
      setError(t("请为每个阶段选择后端"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const store = useAppStore.getState?.();
      if (!store?.runCollaborationTemplate) {
        throw new Error("当前环境不支持协作模板");
      }
      const selected: CollaborationTemplate = {
        ...template,
        stages: template.stages.map((stage, index) => ({
          ...stage,
          backendId: backendIds[index],
          model: models[index]?.trim() || undefined,
        })),
      };
      void Promise.resolve(
        store.runCollaborationTemplate({
          template: selected,
          task: task.trim(),
          backendIds: [...backendIds],
          isolation,
        }),
      )
        .then((result) => {
          if (result?.error) {
            useAppStore.setState?.({ error: result.error });
          }
        })
        .catch((cause) => {
          useAppStore.setState?.({ error: errorMessage(cause) });
        });
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const needsWorktreeWarning = isolation === "shared";

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="collaboration-dialog-title"
        className="app-dialog max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6"
      >
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-primary" />
          <h2 id="collaboration-dialog-title" className="text-lg font-semibold">
            {t("协作模板")}
          </h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "按阶段顺序使用不同后端：上一阶段产出会以不可信引用块传给下一阶段。每个阶段需显式选择后端。",
          )}
        </p>

        <div className="mt-4 space-y-3 text-sm">
          <label className="block">
            <span className="block font-medium">{t("选择模板")}</span>
            <select
              aria-label={t("选择模板")}
              value={selectedTemplateId}
              onChange={(event) => selectTemplate(event.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5"
            >
              {templates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="block font-medium">{t("协作任务")}</span>
            <textarea
              ref={firstFieldRef}
              aria-label={t("协作任务")}
              value={task}
              onChange={(event) => setTask(event.target.value)}
              rows={3}
              placeholder={t("描述要完成的任务；计划、执行、审查三个阶段都会看到它。")}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5"
            />
          </label>

          <fieldset className="space-y-2">
            <legend className="font-medium">{t("阶段后端")}</legend>
            {template.stages.map((stage, index) => (
              <div
                key={`${stage.role}-${index}`}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2"
              >
                <span className="w-10 text-xs font-medium">
                  {t(ROLE_LABEL_KEYS[stage.role])}
                </span>
                <select
                  aria-label={`${t(ROLE_LABEL_KEYS[stage.role])} ${t("后端")}`}
                  value={backendIds[index] ?? ""}
                  onChange={(event) =>
                    setBackendIds((current) =>
                      current.map((value, at) =>
                        at === index ? event.target.value : value,
                      ),
                    )
                  }
                  className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                >
                  <option value="">{t("请选择后端")}</option>
                  {backends.map((backend) => (
                    <option key={backend.id} value={backend.id}>
                      {backend.name}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`${t(ROLE_LABEL_KEYS[stage.role])} ${t("模型（可选）")}`}
                  value={models[index] ?? ""}
                  onChange={(event) =>
                    setModels((current) =>
                      current.map((value, at) =>
                        at === index ? event.target.value : value,
                      ),
                    )
                  }
                  placeholder={t("模型（可选）")}
                  className="w-32 rounded-md border border-border bg-background px-2 py-1 text-xs"
                />
              </div>
            ))}
          </fieldset>

          <fieldset className="space-y-1">
            <legend className="font-medium">{t("隔离方式")}</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="collaboration-isolation"
                checked={isolation === "worktree"}
                onChange={() => setIsolation("worktree")}
              />
              <span>{t("每阶段独立 worktree（默认）")}</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="collaboration-isolation"
                checked={isolation === "shared"}
                onChange={() => setIsolation("shared")}
              />
              <span>{t("共享同一工作区")}</span>
            </label>
            {needsWorktreeWarning ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                {t("共享工作区会有并发修改风险。")}
              </p>
            ) : null}
          </fieldset>

          <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
            <label className="min-w-0 flex-1">
              <span className="block text-xs font-medium">
                {t("另存为模板名称")}
              </span>
              <input
                aria-label={t("另存为模板名称")}
                value={saveName}
                onChange={(event) => setSaveName(event.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
              />
            </label>
            <button
              type="button"
              onClick={saveTemplate}
              disabled={!saveName.trim()}
              className="rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
            >
              {t("保存为模板")}
            </button>
            {!template.builtin ? (
              <button
                type="button"
                onClick={removeTemplate}
                className="rounded-md border border-border px-2 py-1 text-xs"
              >
                {t("删除模板")}
              </button>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="text-xs text-muted-foreground">
              {notice}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-3 py-1.5"
            >
              {t("取消")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void start()}
              className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5 disabled:opacity-50"
            >
              {t("开始协作")}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
