import { useCallback, useEffect, useState } from "react";
import { useT } from "../../i18n";
import { logError } from "../../log";
import { errorText as errorMessage } from "../../errors";
import {
  applyLibraryPlan,
  listLibraryBindings,
  listLibrarySkills,
  planLibrarySkill,
  removeLibrarySkill,
  setLibraryBinding,
  type LibraryPlanAction,
  type LibraryProjectionBinding,
  type LibraryUpdatePlan,
} from "../../library";

const BINDING_ROWS = [
  { backendId: "shared", label: "共享根（.agents/skills）", target: ".agents/skills" },
  { backendId: "claude-code", label: "Claude Code（.claude/skills）", target: ".claude/skills" },
] as const;

function targetBackendLabel(target: string, t: (text: string) => string): string {
  const row = BINDING_ROWS.find((entry) => entry.target === target);
  return row ? t(row.label) : target;
}

function actionLabel(action: LibraryPlanAction, t: (text: string) => string): string {
  switch (action) {
    case "will-update":
      return t("将更新");
    case "will-link":
      return t("将链接");
    case "left-alone":
      return t("保持原样");
    default:
      return t("无需更改");
  }
}

/**
 * Shared Library skill projection panel (P2 T034): list canonical skills under
 * `.zoder/library/skills`, preview a plan per target, apply the exact reviewed
 * digest, and remove only untouched Zoder-owned copies.
 */
export function LibraryProjection({ workspace }: { workspace: string }) {
  const t = useT();
  const [path, setPath] = useState(workspace);
  const [junction, setJunction] = useState(false);
  const [skills, setSkills] = useState<string[]>([]);
  const [bindings, setBindings] = useState<LibraryProjectionBinding[]>([]);
  const [plan, setPlan] = useState<LibraryUpdatePlan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!path && workspace) setPath(workspace);
  }, [path, workspace]);

  const load = useCallback(async () => {
    const target = path.trim();
    if (!target) {
      setSkills([]);
      setBindings([]);
      return;
    }
    try {
      const [nextSkills, nextBindings] = await Promise.all([
        listLibrarySkills(target),
        listLibraryBindings(target).catch(() => []),
      ]);
      setSkills(nextSkills);
      setBindings(nextBindings);
      setError(null);
    } catch (loadError) {
      logError("library-load", loadError);
      setError(errorMessage(loadError));
    }
  }, [path]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (actionError) {
      logError("library-action", actionError);
      setError(errorMessage(actionError));
    } finally {
      setBusy(null);
    }
  }

  async function saveBinding(
    backendId: string,
    patch: Partial<Pick<LibraryProjectionBinding, "delivery" | "state">>,
  ) {
    const target = path.trim();
    if (!target) return;
    const existing = bindings.find(
      (binding) =>
        binding.hostId === "local" &&
        binding.backendId === backendId &&
        !binding.workspaceId,
    );
    const next: LibraryProjectionBinding = {
      hostId: "local",
      backendId,
      delivery: patch.delivery ?? existing?.delivery ?? "copy",
      state: patch.state ?? existing?.state ?? "on",
    };
    await run(`binding:${backendId}`, async () => {
      const saved = await setLibraryBinding(target, next);
      setBindings(saved);
      setNotice(t("已保存投影绑定"));
    });
  }

  return (
    <section className="space-y-3 rounded-md border border-border p-3">
      <div>
        <h3 className="font-medium">{t("共享技能库投影")}</h3>
        <p className="text-xs text-muted-foreground">
          {t("以工作区 .zoder/library/skills 为规范来源；更新前先查看计划，只覆盖 Zoder 写入且未被改动的副本。")}
        </p>
      </div>
      <label className="block text-xs">
        <span>{t("工作区路径")}</span>
        <input
          className="mt-1 w-full rounded border border-border bg-background px-2 py-1"
          value={path}
          onChange={(event) => {
            setPath(event.target.value);
            setPlan(null);
          }}
          aria-label={t("工作区路径")}
        />
      </label>
      <label className="flex items-start gap-1 text-xs">
        <input
          type="checkbox"
          aria-label={t("使用链接（junction，默认关闭）")}
          checked={junction}
          onChange={(event) => {
            setJunction(event.target.checked);
            setPlan(null);
          }}
        />
        <span>
          {t("使用链接（junction，默认关闭）")}
          <span className="block text-[11px] text-muted-foreground">
            {t("链接不可用时自动回退为复制；仅链接 Zoder 管理的目标，不覆盖已有同名文件夹。")}
          </span>
        </span>
      </label>
      <div className="space-y-2 rounded border border-border p-2">
        <h4 className="text-xs font-medium">{t("投影绑定")}</h4>
        <p className="text-[11px] text-muted-foreground">
          {t("按后端控制是否投影及投递方式；复制为默认，链接使用目录 junction 并在不可用时回退。")}
        </p>
        {BINDING_ROWS.map((row) => {
          const existing = bindings.find(
            (binding) =>
              binding.hostId === "local" &&
              binding.backendId === row.backendId &&
              !binding.workspaceId,
          );
          const enabled = existing ? existing.state === "on" : true;
          const delivery = existing?.delivery ?? "copy";
          return (
            <div key={row.backendId} className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  aria-label={t("启用投影：{backend}", { backend: t(row.label) })}
                  checked={enabled}
                  disabled={busy !== null}
                  onChange={(event) =>
                    void saveBinding(row.backendId, {
                      state: event.target.checked ? "on" : "off",
                    })
                  }
                />
                {t(row.label)}
              </label>
              <select
                aria-label={t("投影方式：{backend}", { backend: t(row.label) })}
                value={delivery}
                disabled={busy !== null || !enabled}
                onChange={(event) =>
                  void saveBinding(row.backendId, {
                    delivery: event.target.value as "copy" | "junction",
                  })
                }
                className="rounded border border-input bg-background px-1.5 py-0.5"
              >
                <option value="copy">{t("复制")}</option>
                <option value="junction">{t("链接（junction）")}</option>
              </select>
            </div>
          );
        })}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {notice ? <p role="status" className="text-xs text-muted-foreground">{notice}</p> : null}
      {skills.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("未找到可投影的规范技能")}</p>
      ) : (
        <>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() =>
              void run("remove:all", async () => {
                let removed = 0;
                let kept = 0;
                for (const skill of skills) {
                  const outcome = await removeLibrarySkill(path.trim(), skill);
                  removed += outcome.removed;
                  kept += outcome.retainedModified;
                }
                setPlan(null);
                setNotice(
                  t("已撤销全部投影：移除 {removed} 份副本，保留 {kept} 份已修改副本")
                    .replace("{removed}", String(removed))
                    .replace("{kept}", String(kept)),
                );
                await load();
              })
            }
            className="rounded border border-border px-2 py-1 text-xs"
          >
            {t("撤销全部投影")}
          </button>
          <ul className="space-y-2">
          {skills.map((skill) => (
            <li key={skill} className="rounded border border-border p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs">{skill}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="rounded border border-border px-2 py-1 text-xs"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`plan:${skill}`, async () => {
                        setPlan(await planLibrarySkill(path.trim(), skill, junction));
                      })
                    }
                  >
                    {t("查看计划")}
                  </button>
                  <button
                    type="button"
                    className="rounded border border-border px-2 py-1 text-xs"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`remove:${skill}`, async () => {
                        const outcome = await removeLibrarySkill(path.trim(), skill);
                        setPlan(null);
                        setNotice(
                          t("已移除 {removed} 份副本，保留 {kept} 份已修改副本")
                            .replace("{removed}", String(outcome.removed))
                            .replace("{kept}", String(outcome.retainedModified)),
                        );
                        await load();
                      })
                    }
                  >
                    {t("移除投影")}
                  </button>
                </div>
              </div>
              {plan?.skill === skill ? (
                <div className="mt-2 space-y-2">
                  <ul className="space-y-1 text-xs">
                    {plan.entries.map((entry) => (
                      <li key={entry.target} className="flex flex-wrap items-center gap-2">
                        <span className="font-mono">{entry.target}</span>
                        <span className="text-muted-foreground">
                          {t("后端")}：{targetBackendLabel(entry.target, t)}
                        </span>
                        <span>{actionLabel(entry.action, t)}</span>
                        {entry.reason ? (
                          <span className="text-muted-foreground">{entry.reason}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <p aria-label={t("计划摘要")} className="break-all font-mono text-[11px] text-muted-foreground">
                    {plan.digest}
                  </p>
                  {plan.entries.some(
                    (entry) =>
                      entry.action === "will-update" || entry.action === "will-link",
                  ) ? (
                    <button
                      type="button"
                      className="rounded bg-primary px-2 py-1 text-xs text-primary-foreground"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(`apply:${skill}`, async () => {
                          const outcome = await applyLibraryPlan(
                            path.trim(),
                            skill,
                            plan.digest,
                            junction,
                          );
                          setPlan(null);
                          setNotice(
                            t("已更新 {updated} 个目标，链接 {linked} 个，回退复制 {fallback} 个，跳过 {skipped} 个")
                              .replace("{updated}", String(outcome.updated))
                              .replace("{linked}", String(outcome.linked))
                              .replace("{fallback}", String(outcome.fallbackCopied))
                              .replace("{skipped}", String(outcome.skipped)),
                          );
                          await load();
                        })
                      }
                    >
                      {t("应用此计划")}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
          </ul>
        </>
      )}
    </section>
  );
}
