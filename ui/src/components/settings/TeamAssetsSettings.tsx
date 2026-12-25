import { useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Package, Upload } from "lucide-react";
import { useT } from "../../i18n";
import { errorText as errorMessage } from "../../errors";
import { useAppStore } from "../../state/store";
import {
  applyTeamAssets,
  exportTeamAssets,
  planTeamAssets,
  type TeamAssetsApplyResult,
  type TeamAssetsPlan,
} from "../../teamAssets";

const PLAN_STATUS_KEYS: Record<string, string> = {
  added: "新增",
  replaced: "替换",
  conflict: "冲突",
  skipped: "跳过",
};

/**
 * Team asset package export/import (R4-2). Export is explicit and only covers
 * `.zoder/` supported assets plus non-secret MCP structure; import always shows
 * a plan first and never overwrites conflicting files unless each conflict is
 * explicitly confirmed.
 */
export function TeamAssetsSettings() {
  const t = useT();
  const workspace = useAppStore((state) => state.workspace);
  const [bundleText, setBundleText] = useState("");
  const [plan, setPlan] = useState<TeamAssetsPlan | null>(null);
  const [overwrite, setOverwrite] = useState<Set<string>>(() => new Set());
  const [result, setResult] = useState<TeamAssetsApplyResult | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function exportBundle() {
    setError(null);
    setStatus(null);
    setResult(null);
    if (!isTauri()) {
      setError(t("导出团队资产包仅在桌面应用中可用"));
      return;
    }
    if (!workspace) {
      setError(t("请先选择工作区"));
      return;
    }
    setBusy(true);
    try {
      const content = await exportTeamAssets(workspace);
      const path = await invoke<string | null>("save_file_as", {
        defaultName: "zoder-team-assets.json",
        content,
        title: t("导出团队资产包"),
        filterLabel: t("JSON 文件"),
        extension: "json",
      });
      if (path) setStatus(t("已导出到 {path}", { path }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function previewImport() {
    setError(null);
    setStatus(null);
    setResult(null);
    setPlan(null);
    setOverwrite(new Set());
    if (!workspace) {
      setError(t("请先选择工作区"));
      return;
    }
    if (!bundleText.trim()) {
      setError(t("请粘贴或选择团队资产包 JSON"));
      return;
    }
    setBusy(true);
    try {
      const next = await planTeamAssets(workspace, bundleText);
      const safePlan: TeamAssetsPlan = {
        assets: Array.isArray(next?.assets) ? next.assets : [],
        mcp: Array.isArray(next?.mcp) ? next.mcp : [],
      };
      setPlan(safePlan);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function applyImport() {
    if (!plan || !workspace) return;
    setError(null);
    setStatus(null);
    setBusy(true);
    try {
      const applied = await applyTeamAssets(workspace, bundleText, [
        ...overwrite,
      ]);
      setResult(applied);
      setPlan(null);
      setOverwrite(new Set());
      setStatus(
        t(
          "导入完成：新增 {written}，替换 {replaced}，备份 {backedUp}，跳过 {skipped}，MCP 新增 {mcpAdded}",
          {
            written: applied.written,
            replaced: applied.replaced,
            backedUp: applied.backedUp,
            skipped: applied.skipped,
            mcpAdded: applied.mcpAdded,
          },
        ),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function toggleOverwrite(path: string) {
    setOverwrite((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Package className="h-4 w-4 text-muted-foreground" />
          {t("团队资产")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "导出工作区 .zoder 下受支持资产与非秘密 MCP 结构；包内不包含密钥值，导入前会显示逐项计划。",
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || !workspace}
          onClick={() => void exportBundle()}
          className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          {t("导出团队资产包")}
        </button>
      </div>

      <div className="space-y-2 rounded-md border border-border p-3">
        <label className="block">
          <span className="block text-xs font-medium">
            {t("团队资产包 JSON")}
          </span>
          <textarea
            aria-label={t("团队资产包 JSON")}
            value={bundleText}
            onChange={(event) => setBundleText(event.target.value)}
            rows={5}
            className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 font-mono text-xs"
          />
        </label>
        <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-xs">
          <Upload className="h-3 w-3" />
          {t("选择 JSON 文件")}
          <input
            type="file"
            accept=".json,application/json"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void file.text().then((text) => setBundleText(text));
              event.target.value = "";
            }}
          />
        </label>
        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy || !workspace}
            onClick={() => void previewImport()}
            className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {t("预览导入")}
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      ) : null}
      {result ? (
        <p className="text-xs text-muted-foreground">
          {t("已写入 {written}，已替换 {replaced}，已备份 {backedUp}", {
            written: result.written,
            replaced: result.replaced,
            backedUp: result.backedUp,
          })}
        </p>
      ) : null}

      {plan ? (
        <div className="space-y-2 rounded-md border border-border p-3">
          <p className="text-xs font-medium">{t("导入计划")}</p>
          {plan.assets.length === 0 && plan.mcp.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("包中没有可导入的条目")}
            </p>
          ) : null}
          <ul className="space-y-1 text-xs">
            {plan.assets.map((item) => (
              <li key={item.path} className="flex items-center gap-2">
                <span className="font-mono">{item.path}</span>
                <span className="text-muted-foreground">
                  {t(PLAN_STATUS_KEYS[item.status] ?? item.status)}
                </span>
                {item.reason ? (
                  <span className="text-muted-foreground">({item.reason})</span>
                ) : null}
                {item.status === "conflict" ? (
                  <label className="ml-auto flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={overwrite.has(item.path)}
                      onChange={() => toggleOverwrite(item.path)}
                    />
                    <span>{t("确认覆盖（先备份）")}</span>
                  </label>
                ) : null}
              </li>
            ))}
            {plan.mcp.map((item) => (
              <li key={`mcp-${item.serverId}`} className="flex items-center gap-2">
                <span>MCP {item.name || item.serverId}</span>
                <span className="text-muted-foreground">
                  {t(PLAN_STATUS_KEYS[item.status] ?? item.status)}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPlan(null)}
              className="rounded-md border border-border px-3 py-1.5 text-xs"
            >
              {t("取消")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void applyImport()}
              className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5 text-xs disabled:opacity-50"
            >
              {t("确认导入")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
