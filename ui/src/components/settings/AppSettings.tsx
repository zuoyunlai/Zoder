import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { Download, Eye, LayoutGrid, Plus, RefreshCw, Search, Trash2, Upload, X } from "lucide-react";
import { useCapability } from "../../backendCapabilities";
import { useAppStore } from "../../state/store";
import { useT } from "../../i18n";
import type { GooseApp } from "../../apps";
import {
  hydrateInstallSources,
  installSourceFor,
  recordInstallSource,
  removeInstallSource,
} from "../../installSources";
import { UnsupportedNotice } from "../UnsupportedNotice";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function AppSettings() {
  const t = useT();
  const listApps = useAppStore((state) => state.listApps);
  const importApp = useAppStore((state) => state.importApp);
  const exportApp = useAppStore((state) => state.exportApp);
  const deleteApp = useAppStore((state) => state.deleteApp);
  const workspace = useAppStore((state) => state.workspace);
  const disabled = useCapability("apps") === "off";

  const [apps, setApps] = useState<GooseApp[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [importHtml, setImportHtml] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<{
    name: string;
    url?: string;
    html?: string;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [, setSourcesReady] = useState(false);

  useEffect(() => {
    void hydrateInstallSources().then(() => setSourcesReady(true));
  }, []);

  useEffect(() => {
    if (!preview?.url) return;
    return () => {
      void invoke("release_app_html").catch(() => {});
    };
  }, [preview?.url]);

  async function refresh() {
    setLoading(true);
    try {
      setApps(await listApps());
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
  }, [disabled]);

  async function runImport() {
    if (importHtml === null) return;
    if (!importHtml.trim()) {
      setError(t("请粘贴应用 HTML 或选择文件"));
      return;
    }
    setImporting(true);
    setError(null);
    setMessage(null);
    try {
      if (
        !window.confirm(
          t(
            "导入的应用会在沙箱中运行脚本并可能访问网络。继续导入吗？",
          ),
        )
      ) {
        return;
      }
      const name = await importApp(importHtml);
      recordInstallSource("apps", name, { html: importHtml }, "import");
      setImportHtml(null);
      setMessage(t("已导入应用“{name}”", { name }));
      await refresh();
    } catch (importError) {
      setError(errorMessage(importError));
    } finally {
      setImporting(false);
    }
  }

  async function save(app: GooseApp) {
    setBusy(app.name);
    setError(null);
    try {
      const html = await exportApp(app.name);
      if (getPlatformCapabilities().desktop && workspace) {
        const relative = `${app.name.replace(/[\\/:*?"<>|\s]+/g, "-")}.html`;
        await invoke("write_workspace_file", {
          workspace,
          relative,
          content: html,
        });
        setMessage(t("已导出到 {path}", { path: relative }));
      } else {
        setMessage(t("导出内容已生成，共 {count} 字符", { count: html.length }));
      }
    } catch (exportError) {
      setError(errorMessage(exportError));
    } finally {
      setBusy(null);
    }
  }

  async function openPreview(app: GooseApp) {
    setBusy(app.name);
    setError(null);
    try {
      const html = await exportApp(app.name);
      if (getPlatformCapabilities().desktop) {
        const url = await invoke<string>("prepare_app_html", {
          name: app.name,
          html,
        });
        setPreview({ name: app.name, url });
      } else {
        setPreview({ name: app.name, html });
      }
    } catch (exportError) {
      setError(errorMessage(exportError));
    } finally {
      setBusy(null);
    }
  }

  async function remove(app: GooseApp) {
    if (!window.confirm(t("删除应用“{name}”？", { name: app.name }))) return;
    setError(null);
    try {
      await deleteApp(app.name);
      removeInstallSource("apps", app.name);
      setMessage(t("已删除应用“{name}”", { name: app.name }));
      await refresh();
    } catch (deleteError) {
      setError(errorMessage(deleteError));
    }
  }

  if (disabled) {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <LayoutGrid className="h-4 w-4 text-muted-foreground" />
            {t("应用")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("应用由对话或导入创建，可预览、导出为 HTML 或删除。")}
          </p>
        </div>
        <UnsupportedNotice capability="apps" />
      </div>
    );
  }

  if (importHtml !== null) {
    return (
      <div className="space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Upload className="h-4 w-4 text-muted-foreground" />
          {t("导入应用")}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t("选择 goose 应用 HTML 文件，或直接粘贴 HTML 内容。")}
        </p>
        <input
          type="file"
          accept=".html,.htm"
          aria-label={t("选择应用文件")}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            void file.text().then((text) => setImportHtml(text));
          }}
        />
        <textarea
          aria-label={t("应用 HTML")}
          value={importHtml}
          onChange={(event) => setImportHtml(event.target.value)}
          rows={10}
          placeholder="<html>…</html>"
          className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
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
              setImportHtml(null);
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

  const needle = query.trim().toLowerCase();
  const visibleApps = needle
    ? apps.filter(
        (app) =>
          app.name.toLowerCase().includes(needle) ||
          (app.description ?? "").toLowerCase().includes(needle),
      )
    : apps;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <LayoutGrid className="h-4 w-4 text-muted-foreground" />
            {t("应用")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("应用由对话或导入创建，可预览、导出为 HTML 或删除。")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setImportHtml("");
              setError(null);
              setMessage(null);
            }}
            className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
          >
            <Plus className="h-4 w-4" />
            {t("导入应用")}
          </button>
          <button
            type="button"
            aria-label={t("刷新应用")}
            title={t("刷新")}
            onClick={() => void refresh()}
            disabled={loading}
            className="rounded-md border border-border p-1.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索应用…")}
          aria-label={t("搜索应用…")}
          className="w-full rounded-md border border-input bg-background py-1.5 pl-7 pr-2 text-sm"
        />
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : visibleApps.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {query.trim() ? t("未找到应用") : t("还没有应用。")}
        </p>
      ) : (
        <ul className="space-y-2">
          {visibleApps.map((app) => (
            <li
              key={app.uri}
              className="rounded-lg border border-border bg-background/60 px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {app.name}
                  </span>
                  {app.deletable ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("可删除")}
                    </span>
                  ) : null}
                  {installSourceFor("apps", app.name) ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("导入")}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={t("预览 {name}", { name: app.name })}
                    title={t("预览")}
                    onClick={() => void openPreview(app)}
                    disabled={busy === app.name}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
                  >
                    <Eye className="h-3 w-3" />
                    {t("预览")}
                  </button>
                  <button
                    type="button"
                    aria-label={t("导出 {name}", { name: app.name })}
                    title={t("导出为 HTML")}
                    onClick={() => void save(app)}
                    disabled={busy === app.name}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
                  >
                    <Download className="h-3 w-3" />
                    {t("导出")}
                  </button>
                  {app.deletable ? (
                    <button
                      type="button"
                      aria-label={t("删除 {name}", { name: app.name })}
                      title={t("删除")}
                      onClick={() => void remove(app)}
                      className="rounded-md border border-border px-2 py-1 text-xs text-destructive"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  ) : null}
                </span>
              </div>
              {app.description ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {app.description}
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

      {preview ? (
        <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
          <div className="app-dialog flex h-[80vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-border/70 bg-background/40 px-4 py-2">
              <span className="truncate text-sm font-medium">{preview.name}</span>
              <button
                type="button"
                aria-label={t("关闭预览")}
                onClick={() => setPreview(null)}
                className="rounded p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <iframe
              title={preview.name}
              {...(preview.url
                ? {
                    src: preview.url,
                    sandbox:
                      "allow-scripts allow-same-origin allow-forms allow-modals",
                  }
                : { srcDoc: preview.html ?? "", sandbox: "allow-scripts" })}
              className="min-h-0 flex-1 bg-white"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
