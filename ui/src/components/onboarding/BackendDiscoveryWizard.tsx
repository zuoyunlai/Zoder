import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import { useAppStore } from "../../state/store";
import { errorText as errorMessage } from "../../errors";
import { logError } from "../../log";
import {
  discoverBackends,
  listBackends,
  resolveBackendPreset,
  saveBackend,
  setDefaultBackend,
  testBackend,
} from "../../backendAdmin";
import {
  backendLabel,
  describeBackendTarget,
  type BackendProfile,
} from "../../backendProfiles";
import type { DiscoveredBackend } from "../../backendProfiles";
import { BUNDLED_BACKEND_ID } from "../../workspace";

type Step = "detect" | "select" | "confirm" | "done";

type CardStatus =
  | "resolving"
  | "ready"
  | "submitting"
  | "confirmed"
  | "failed"
  | "skipped";

interface CardState {
  status: CardStatus;
  profile?: BackendProfile;
  resolvedCommand?: string;
  resolvedArgs?: string[];
  error?: string;
}

const AUTH_HINTS: Record<string, string> = {
  "goose-provider-config": "使用 goose 自己的 provider 配置",
  "claude-login": "需要先登录 Claude CLI（本步不会登录）",
  "codex-app-server": "需要先登录 Codex（本步不会登录）",
  "gemini-login": "需要先登录 Gemini CLI（本步不会登录）",
};


export function BackendDiscoveryWizard() {
  const t = useT();
  const open = useAppStore((state) => state.discoveryWizardOpen);
  const closeWizard = useAppStore((state) => state.closeDiscoveryWizard);
  const [step, setStep] = useState<Step>("detect");
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<DiscoveredBackend[]>([]);
  const [profiles, setProfiles] = useState<BackendProfile[]>([]);
  const [activeId, setActiveId] = useState(BUNDLED_BACKEND_ID);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [added, setAdded] = useState<BackendProfile[]>([]);
  const [defaultChoice, setDefaultChoice] = useState(BUNDLED_BACKEND_ID);
  const [guide, setGuide] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);

  async function scan() {
    setScanning(true);
    setScanError(null);
    try {
      const [found, list] = await Promise.all([discoverBackends(), listBackends()]);
      setCandidates(found);
      setProfiles(list.profiles);
      setActiveId(list.activeId);
      setSelected(
        new Set(
          found
            .filter((item) => item.group === "discovered")
            .map((item) => item.presetId),
        ),
      );
      setStep("detect");
    } catch (error) {
      logError("backend-discover", error);
      setScanError(errorMessage(error));
    } finally {
      setScanning(false);
    }
  }

  // Each time the modal opens it starts from a fresh scan (step 1).
  useEffect(() => {
    if (!open) return;
    setCards({});
    setAdded([]);
    setGuide(null);
    setDefaultChoice(activeId);
    void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  const configuredNames = useMemo(
    () => new Set(profiles.map((profile) => profile.id)),
    [profiles],
  );

  if (!open) return null;

  function close() {
    if (Object.values(cards).some((card) => card.status === "submitting")) return;
    closeWizard(true);
  }

  function uniqueProfileId(presetId: string): string {
    if (!configuredNames.has(presetId)) return presetId;
    let index = 2;
    while (configuredNames.has(`${presetId}-${index}`)) index += 1;
    return `${presetId}-${index}`;
  }

  async function prepareConfirm() {
    const next: Record<string, CardState> = {};
    for (const presetId of selected) {
      const candidate = candidates.find((item) => item.presetId === presetId);
      if (!candidate) continue;
      next[presetId] = { status: "resolving" };
      setCards({ ...next });
      try {
        const resolved = await resolveBackendPreset(presetId);
        next[presetId] = {
          status: "ready",
          resolvedCommand: resolved.command,
          resolvedArgs: resolved.args,
          profile: {
            id: uniqueProfileId(presetId),
            name: candidate.label,
            transport: {
              kind: "stdio",
              command: resolved.command,
              args: resolved.args,
              cwd: "",
              envNames: [],
            },
            trustedHash: null,
            preset: presetId,
          },
        };
      } catch (error) {
        next[presetId] = { status: "failed", error: errorMessage(error) };
      }
      setCards({ ...next });
    }
    setAdded([]);
    setStep("confirm");
  }

  async function confirmCard(presetId: string) {
    const card = cards[presetId];
    if (!card?.profile || card.status === "submitting" || card.status === "confirmed") {
      return;
    }
    setCards((current) => ({
      ...current,
      [presetId]: { ...card, status: "submitting", error: undefined },
    }));
    try {
      const check = await testBackend({ ...card.profile, trustedHash: null });
      if (!check.ok) {
        setCards((current) => ({
          ...current,
          [presetId]: {
            ...card,
            status: "failed",
            error: check.problems.join("；") || t("命令校验未通过"),
          },
        }));
        return;
      }
      await saveBackend({ ...card.profile, trustedHash: check.hash });
      const saved = { ...card.profile, trustedHash: check.hash };
      setAdded((current) => [
        ...current.filter((profile) => profile.id !== saved.id),
        saved,
      ]);
      setCards((current) => ({
        ...current,
        [presetId]: { ...card, profile: saved, status: "confirmed", error: undefined },
      }));
    } catch (error) {
      logError("backend-wizard-confirm", error);
      setCards((current) => ({
        ...current,
        [presetId]: { ...card, status: "failed", error: errorMessage(error) },
      }));
    }
  }

  async function confirmAll() {
    for (const presetId of Object.keys(cards)) {
      if (cards[presetId]?.status === "ready" || cards[presetId]?.status === "failed") {
        if (cards[presetId]?.profile) await confirmCard(presetId);
      }
    }
  }

  function skipCard(presetId: string) {
    setCards((current) => ({
      ...current,
      [presetId]: { ...current[presetId], status: "skipped" },
    }));
  }

  const allResolved =
    Object.keys(cards).length > 0 &&
    Object.values(cards).every(
      (card) => card.status === "confirmed" || card.status === "skipped",
    );
  const anySubmitting = Object.values(cards).some((card) => card.status === "submitting");

  async function finish() {
    setStep("done");
  }

  async function chooseDefault(id: string) {
    setDefaultChoice(id);
    if (id === activeId) return;
    try {
      await setDefaultBackend(id);
    } catch (error) {
      logError("backend-wizard-default", error);
    }
  }

  const configuredRows = profiles;
  const discoveredRows = candidates.filter(
    (candidate) =>
      candidate.group === "discovered" && !configuredNames.has(candidate.presetId),
  );
  const dependencyRows = candidates.filter(
    (candidate) => candidate.group === "needs-dependency",
  );
  const missingRows = candidates.filter(
    (candidate) => candidate.group === "not-found",
  );

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="discovery-wizard-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
            return;
          }
          if (event.key === "Tab") {
            const focusable = Array.from(
              dialogRef.current?.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
              ) ?? [],
            );
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            const active = document.activeElement;
            if (event.shiftKey) {
              if (active === first || active === titleRef.current) {
                event.preventDefault();
                last.focus();
              }
            } else if (active === last) {
              event.preventDefault();
              first.focus();
            } else if (active === titleRef.current) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
        className="app-dialog flex max-h-[80vh] w-full max-w-[720px] flex-col overflow-hidden rounded-xl"
      >
        <header className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2
            ref={titleRef}
            id="discovery-wizard-title"
            tabIndex={-1}
            className="text-sm font-semibold"
          >
            {t("发现本机后端")}
          </h2>
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span aria-hidden="true">
              {t("1 检测 · 2 选择 · 3 确认 · 4 完成")}
            </span>
            <button
              type="button"
              disabled={anySubmitting}
              onClick={close}
              className="rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50"
            >
              {t("跳过")}
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-sm">
          {step === "detect" ? (
            <div aria-live="polite">
              <p>{t("正在检查本机可用的智能体（不会启动任何程序）")}</p>
              {scanning ? <p>{t("正在检测…")}</p> : null}
              {scanError ? (
                <div role="alert" className="mt-2 text-xs text-destructive">
                  <p>{t("检测失败：{message}", { message: scanError })}</p>
                  <button
                    type="button"
                    onClick={() => void scan()}
                    className="mt-1 rounded border border-border px-2 py-0.5 text-xs"
                  >
                    {t("重试")}
                  </button>
                </div>
              ) : null}
              {!scanning && !scanError ? (
                <p className="text-xs text-muted-foreground">
                  {t("发现 {count} 个候选（本机探测，未启动任何程序）", {
                    count: candidates.length,
                  })}
                </p>
              ) : null}
            </div>
          ) : null}

          {step === "select" ? (
            <div className="space-y-3">
              {configuredRows.length > 0 ? (
                <section>
                  <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                    {t("已配置")} · {configuredRows.length}
                  </h3>
                  <ul className="space-y-1 text-xs">
                    {configuredRows.map((profile) => (
                      <li key={profile.id}>{backendLabel(profile, t)}</li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <section>
                <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                  {t("本机已发现")} · {discoveredRows.length}
                </h3>
                {discoveredRows.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t("未发现可添加的后端，可在设置中手动填写命令")}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {discoveredRows.map((candidate) => (
                      <li key={candidate.presetId} className="rounded border border-border p-2">
                        <label className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={selected.has(candidate.presetId)}
                            onChange={(event) => {
                              setSelected((current) => {
                                const next = new Set(current);
                                if (event.target.checked) next.add(candidate.presetId);
                                else next.delete(candidate.presetId);
                                return next;
                              });
                            }}
                          />
                          <span className="min-w-0">
                            <span className="block font-medium">{candidate.label}</span>
                            <span className="block truncate font-mono text-[11px] text-muted-foreground">
                              {candidate.resolved ?? candidate.command}
                            </span>
                            <span className="block text-[11px] text-muted-foreground">
                              {t("形态：{surface}", {
                                surface:
                                  candidate.surface === "terminal"
                                    ? t("终端托管")
                                    : candidate.surface === "both"
                                      ? t("结构化 / 终端托管")
                                      : t("结构化"),
                              })}
                              {candidate.minVersion
                                ? ` · ${t("最低要求版本：{version}", { version: candidate.minVersion })}`
                                : ""}
                              {candidate.authHint
                                ? ` · ${t("登录提示：{hint}", {
                                    hint: t(AUTH_HINTS[candidate.authHint] ?? "需要先完成该后端的登录"),
                                  })}`
                                : ""}
                            </span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {dependencyRows.length > 0 ? (
                <section>
                  <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                    {t("需要依赖")} · {dependencyRows.length}
                  </h3>
                  <ul className="space-y-1 text-xs text-muted-foreground">
                    {dependencyRows.map((candidate) => (
                      <li key={candidate.presetId}>
                        {candidate.label} · {t("缺少依赖")}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {missingRows.length > 0 ? (
                <details className="text-xs text-muted-foreground">
                  <summary>
                    {t("未找到")} · {missingRows.length}
                  </summary>
                  <ul className="mt-1 space-y-1">
                    {missingRows.map((candidate) => (
                      <li key={candidate.presetId}>{candidate.label}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}

          {step === "confirm" ? (
            <div className="space-y-3">
              {Object.entries(cards).map(([presetId, card]) => {
                const candidate = candidates.find((item) => item.presetId === presetId);
                const rows = card.profile
                  ? describeBackendTarget(card.profile.transport, card.resolvedCommand).rows
                  : [];
                return (
                  <section key={presetId} className="rounded border border-border p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">
                        {candidate?.label ?? presetId}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {card.status === "confirmed"
                          ? t("已确认")
                          : card.status === "skipped"
                            ? t("已跳过")
                            : card.status === "failed"
                              ? t("失败")
                              : card.status === "submitting"
                                ? t("保存中…")
                                : card.status === "resolving"
                                  ? t("解析中…")
                                  : t("未确认")}
                      </span>
                    </div>
                    {card.status === "ready" ||
                    card.status === "submitting" ||
                    card.status === "confirmed" ||
                    card.status === "failed" ? (
                      <>
                        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px]">
                          {rows.map((row) => (
                            <div key={row.labelKey} className="contents">
                              <dt className="text-muted-foreground">{t(row.labelKey)}</dt>
                              <dd className="truncate font-mono">{row.value ?? "—"}</dd>
                            </div>
                          ))}
                          <dt className="text-muted-foreground">{t("参数")}</dt>
                          <dd className="truncate font-mono">
                            {card.resolvedArgs?.join(" ") ?? "—"}
                          </dd>
                          <dt className="text-muted-foreground">{t("最低要求版本")}</dt>
                          <dd>{candidate?.minVersion ?? "—"}</dd>
                          <dt className="text-muted-foreground">{t("形态")}</dt>
                          <dd>{candidate?.surface === "terminal" ? t("终端托管") : t("结构化")}</dd>
                        </dl>
                        <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">
                          {t("外部后端以当前用户权限运行，不继承 Zoder 的 goose 补丁。")}
                        </p>
                      </>
                    ) : null}
                    {card.error ? (
                      <p role="alert" className="mt-1 text-xs text-destructive">
                        {card.error}
                      </p>
                    ) : null}
                    <div className="mt-2 flex gap-2">
                      {card.status === "ready" ||
                      (card.status === "failed" && card.profile) ? (
                        <button
                          type="button"
                          disabled={anySubmitting}
                          onClick={() => void confirmCard(presetId)}
                          className="rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
                        >
                          {card.status === "failed" ? t("重试") : t("确认并添加")}
                        </button>
                      ) : null}
                      {card.status !== "confirmed" && card.status !== "skipped" ? (
                        <button
                          type="button"
                          disabled={anySubmitting}
                          onClick={() => skipCard(presetId)}
                          className="rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
                        >
                          {t("跳过这项")}
                        </button>
                      ) : null}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : null}

          {step === "done" ? (
            <div className="space-y-3">
              <p aria-live="polite">
                {t("已添加 {added} 个后端（跳过 {skipped} 个）", {
                  added: added.length,
                  skipped: Object.values(cards).filter((card) => card.status === "skipped").length,
                })}
              </p>
              {added.length > 0 ? (
                <ul className="list-disc pl-5 text-xs">
                  {added.map((profile) => (
                    <li key={profile.id}>{profile.name}</li>
                  ))}
                </ul>
              ) : null}
              <fieldset className="space-y-1 text-xs">
                <legend className="mb-1 font-medium">{t("默认后端（新建会话使用）")}</legend>
                {[
                  ...profiles.filter((profile) => profile.builtin === true),
                  ...added,
                ]
                  .map((profile) => ({
                    id: profile.id,
                    label: backendLabel(profile, t),
                  }))
                  .map((option) => (
                  <label key={option.id} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="wizard-default-backend"
                      checked={defaultChoice === option.id}
                      onChange={() => void chooseDefault(option.id)}
                    />
                    {option.label}
                  </label>
                ))}
              </fieldset>
              <div className="flex flex-wrap gap-2">
                {added[0] ? (
                  <button
                    type="button"
                    onClick={() => {
                      const target = added[0];
                      void testBackend(target)
                        .then((view) => {
                          setGuide(
                            view.ok
                              ? `连接正常（${view.elapsedMs ?? 0} ms）`
                              : view.problems.join("；") || t("连接失败"),
                          );
                        })
                        .catch((error) => setGuide(errorMessage(error)));
                    }}
                    className="rounded-md border border-border px-2 py-1 text-xs"
                  >
                    {t("测试连接…")}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setGuide(t("请打开终端，按对应 CLI 的官方指引完成登录或安装。"))}
                  className="rounded-md border border-border px-2 py-1 text-xs"
                >
                  {t("查看登录/安装指引")}
                </button>
              </div>
              {guide ? <p className="text-xs text-muted-foreground">{guide}</p> : null}
            </div>
          ) : null}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
          <div>
            {step !== "detect" && step !== "done" ? (
              <button
                type="button"
                disabled={anySubmitting}
                onClick={() => setStep(step === "confirm" ? "select" : "detect")}
                className="rounded-md border border-border px-3 py-1.5 text-xs disabled:opacity-50"
              >
                {t("上一步")}
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {step === "detect" ? (
              <button
                type="button"
                disabled={scanning || scanError !== null}
                onClick={() => setStep("select")}
                className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
              >
                {t("下一步")}
              </button>
            ) : null}
            {step === "select" ? (
              <button
                type="button"
                disabled={selected.size === 0}
                onClick={() => void prepareConfirm()}
                className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
              >
                {t("确认 {count} 个后端", { count: selected.size })}
              </button>
            ) : null}
            {step === "confirm" ? (
              allResolved ? (
                <button
                  type="button"
                  onClick={() => void finish()}
                  className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
                >
                  {t("完成")}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={anySubmitting}
                  onClick={() => void confirmAll()}
                  className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
                >
                  {t("确认全部所选")}
                </button>
              )
            ) : null}
            {step === "done" ? (
              <button
                type="button"
                onClick={close}
                className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
              >
                {t("开始使用")}
              </button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  );
}
