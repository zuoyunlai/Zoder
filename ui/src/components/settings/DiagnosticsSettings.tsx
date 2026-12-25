import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { errorText as errorMessage } from "../../errors";
import { Activity, Copy, Download } from "lucide-react";
import { useCapability } from "../../backendCapabilities";
import { useT } from "../../i18n";
import { redactText } from "../../redaction";
import { allFeatureFlags } from "../../features";
import { getLocalMetrics } from "../../metrics";
import { buildDiagnosticsExport } from "../../diagnosticsExport";
import { contractSnapshot } from "../../backendContract";
import { useAppStore } from "../../state/store";
import { listBackends } from "../../backendAdmin";
import { backendLabel } from "../../backendProfiles";
import { UnsupportedNotice } from "../UnsupportedNotice";
import { AuditUsagePanel, type AuditUsageBackend } from "./AuditUsagePanel";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function DiagnosticsSettings() {
  const t = useT();
  const currentId = useAppStore((state) => state.currentId);
  const getDiagnostics = useAppStore((state) => state.getDiagnostics);
  const disabled = useCapability("diagnostics") === "off";
  const [report, setReport] = useState<unknown>(null);
  const [level, setLevel] = useState<"summary" | "full">("summary");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [exportedPath, setExportedPath] = useState<string | null>(null);
  const [backends, setBackends] = useState<AuditUsageBackend[]>([]);
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void listBackends()
      .then((list) => {
        if (cancelled) return;
        // The list already carries the bundled backend flagged `builtin`.
        setBackends(
          (list.profiles ?? []).map((profile) => ({
            id: profile.id,
            name: backendLabel(profile, tRef.current),
          })),
        );
      })
      .catch(() => {
        // Keep the empty list when the backend list is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const json = report ? redactText(JSON.stringify(report, null, 2)) : "";
  const system = record(record(report).system);
  const errors = Array.isArray(record(report).errors)
    ? (record(report).errors as unknown[]).map(record)
    : [];
  const extensions = stringList(record(record(report).extensions).enabled);
  const logs = record(record(report).logs);
  const cliLogs = Array.isArray(logs.cli) ? logs.cli.length : 0;
  const llmLogs = Array.isArray(logs.llm) ? logs.llm.length : 0;

  async function load(next: "summary" | "full") {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setReport(await getDiagnostics(next));
      setLevel(next);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!json) return;
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(t("复制失败"));
    }
  }

  async function exportPackage() {
    if (!report) return;
    setError(null);
    setExportedPath(null);
    try {
      const { backendStatus, backendInfo } = useAppStore.getState();
      const content = buildDiagnosticsExport({
        report,
        metrics: getLocalMetrics(),
        features: allFeatureFlags(),
        contract: contractSnapshot(
          backendStatus?.kind,
          backendInfo?.agentCapabilities ?? null,
        ),
      });
      const stamp = new Date()
        .toISOString()
        .slice(0, 19)
        .replace(/[:T]/g, "-");
      const path = await invoke<string | null>("save_file_as", {
        defaultName: `zoder-diagnostics-${stamp}.json`,
        content,
        title: t("导出诊断包"),
        filterLabel: t("JSON 文件"),
        extension: "json",
      });
      if (path) setExportedPath(path);
    } catch (exportError) {
      setError(
        t("导出失败：{message}", { message: errorMessage(exportError) }),
      );
    }
  }

  if (disabled) {
    return (
      <div className="space-y-4 text-sm">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Activity className="h-4 w-4 text-muted-foreground" />
            {t("诊断")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("生成当前会话的 Agent 诊断报告，包含系统、扩展、日志与错误。")}
          </p>
        </div>
        <UnsupportedNotice capability="diagnostics" />
      </div>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Activity className="h-4 w-4 text-muted-foreground" />
          {t("诊断")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("生成当前会话的 Agent 诊断报告，包含系统、扩展、日志与错误。")}
        </p>
      </div>

      <AuditUsagePanel backends={backends} />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void load("summary")}
          disabled={!currentId || busy}
          className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          {t("生成摘要")}
        </button>
        <button
          type="button"
          onClick={() => void load("full")}
          disabled={!currentId || busy}
          className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          {t("生成完整报告")}
        </button>
        <button
          type="button"
          onClick={() => void copy()}
          disabled={!json}
          className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          <Copy className="h-3.5 w-3.5" />
          {copied ? t("已复制") : t("复制 JSON")}
        </button>
        <button
          type="button"
          onClick={() => void exportPackage()}
          disabled={!report || busy}
          className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          {t("导出诊断包")}
        </button>
      </div>

      {exportedPath ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("已导出到 {path}", { path: exportedPath })}
        </p>
      ) : null}

      {!currentId ? (
        <p className="text-sm text-muted-foreground">{t("请先选择会话")}</p>
      ) : null}

      {level === "full" ? (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          {t("完整报告包含配置与日志，分享前请检查。")}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {report ? (
        <div className="space-y-3">
          <div className="rounded-md border border-border bg-background/60 p-3 text-xs">
            <p>
              {t("模型")}：{text(system.provider)} / {text(system.model)}
            </p>
            <p className="mt-1 text-muted-foreground">
              {text(system.os)} {text(system.osVersion)} ·{" "}
              {text(system.architecture)} · {text(system.appVersion)}
            </p>
            <p className="mt-1 text-muted-foreground">
              {t("扩展")}：{extensions.length > 0 ? extensions.join(", ") : "—"} ·
              CLI {cliLogs} · LLM {llmLogs}
            </p>
          </div>

          <div>
            <p className="text-xs font-medium">{t("错误")}</p>
            {errors.length === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("没有错误")}
              </p>
            ) : (
              <ul className="mt-1 space-y-1 text-xs">
                {errors.map((entry, index) => (
                  <li key={index} className="text-destructive">
                    {text(entry.path) ? `${text(entry.path)}: ` : ""}
                    {text(entry.message)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <details className="rounded-md border border-border bg-background/60 p-3 text-xs">
            <summary className="cursor-pointer font-medium">
              {t("完整 JSON")}
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap font-mono text-[11px]">
              {json}
            </pre>
          </details>
        </div>
      ) : null}
    </div>
  );
}
