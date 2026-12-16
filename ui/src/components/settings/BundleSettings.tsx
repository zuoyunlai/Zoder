import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Package, Upload } from "lucide-react";
import { useCapability } from "../../backendCapabilities";
import { useT } from "../../i18n";
import { useAppStore } from "../../state/store";
import {
  bundleManifest,
  parseBundle,
  parseCatalog,
  recipeBundleItem,
  skillBundleItem,
  verifyBundle,
  type CatalogBundle,
  type CatalogManifest,
  type BundleItem,
} from "../../bundles";
import { recordRecipeImport } from "../../recipeSources";
import { recordSkillLocks } from "../../skillsLock";
import type { SkillEntry } from "../../skills";
import { UnsupportedNotice } from "../UnsupportedNotice";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function BundleSettings() {
  const t = useT();
  const listSkills = useAppStore((state) => state.listSkills);
  const exportSkill = useAppStore((state) => state.exportSkill);
  const importSkill = useAppStore((state) => state.importSkill);
  const listRecipes = useAppStore((state) => state.listRecipes);
  const saveRecipe = useAppStore((state) => state.saveRecipe);
  const workspace = useAppStore((state) => state.workspace);
  const disabled = useCapability("skills") === "off";

  const [name, setName] = useState("team");
  const [title, setTitle] = useState(() => t("团队集合包"));
  const [description, setDescription] = useState("");
  const [bundleText, setBundleText] = useState("");
  const [importText, setImportText] = useState("");
  const [globalSkills, setGlobalSkills] = useState(false);
  const [busy, setBusy] = useState(false);
  const [catalogUrl, setCatalogUrl] = useState("");
  const [catalog, setCatalog] = useState<CatalogManifest | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function exportBundle() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const items: BundleItem[] = [];
      for (const skill of await listSkills()) {
        const exported = await exportSkill(skill);
        items.push(await skillBundleItem(skill.name, exported.json));
      }
      for (const entry of await listRecipes()) {
        items.push(await recipeBundleItem(entry.recipe.title, entry.recipe));
      }
      if (items.length === 0) {
        setError(t("没有可导出的技能或配方"));
        return;
      }
      setBundleText(
        JSON.stringify(
          bundleManifest({ name: name.trim(), title: title.trim(), description }, items),
          null,
          2,
        ),
      );
      setMessage(
        t("已生成集合包（{count} 个条目）", { count: items.length }),
      );
    } catch (exportError) {
      setError(errorMessage(exportError));
    } finally {
      setBusy(false);
    }
  }

  async function importBundleText(text: string): Promise<void> {
    const bundle = parseBundle(text);
    await verifyBundle(bundle);
    let skills = 0;
    let recipes = 0;
    const failures: string[] = [];
    const importedSkills: SkillEntry[] = [];
    for (const item of bundle.items) {
      try {
        if (item.kind === "skill") {
          const entries = await importSkill(item.data, globalSkills);
          importedSkills.push(...entries);
          skills += entries.length;
        } else {
          const id = await saveRecipe(item.recipe);
          recipes += 1;
          try {
            await recordRecipeImport(
              id,
              item.recipe,
              `bundle:${bundle.name}`,
              "content",
            );
          } catch {
            // The recipe is imported; provenance failure must not undo it.
          }
        }
      } catch (itemError) {
        failures.push(`${item.name}: ${errorMessage(itemError)}`);
      }
    }
    if (workspace && importedSkills.length > 0) {
      try {
        await recordSkillLocks(
          workspace,
          importedSkills,
          `bundle:${bundle.name}`,
        );
      } catch {
        // The skills are imported; lock failure must not undo them.
      }
    }
    setMessage(
      t("已导入集合包：{skills} 个技能，{recipes} 个配方", {
        skills,
        recipes,
      }),
    );
    if (failures.length > 0) {
      setError(t("部分条目导入失败：{failures}", { failures: failures.join("；") }));
    }
  }

  async function importBundle() {
    if (!importText.trim()) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await importBundleText(importText);
    } catch (importError) {
      setError(errorMessage(importError));
    } finally {
      setBusy(false);
    }
  }

  async function loadCatalog() {
    if (!catalogUrl.trim()) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const text = await invoke<string>("fetch_remote_text", {
        url: catalogUrl.trim(),
      });
      setCatalog(parseCatalog(text));
    } catch (catalogError) {
      setError(errorMessage(catalogError));
    } finally {
      setBusy(false);
    }
  }

  async function importFromCatalog(entry: CatalogBundle) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const text = await invoke<string>("fetch_remote_text", {
        url: entry.url,
      });
      await importBundleText(text);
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
            <Package className="h-4 w-4 text-muted-foreground" />
            {t("集合包")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "集合包把技能与配方打成一个带哈希的 JSON；导入时逐个校验哈希。集合包未签名，只代表内容未被改动。",
            )}
          </p>
        </div>
        <UnsupportedNotice capability="skills" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Package className="h-4 w-4 text-muted-foreground" />
          {t("集合包")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "集合包把技能与配方打成一个带哈希的 JSON；导入时逐个校验哈希。集合包未签名，只代表内容未被改动。",
          )}
        </p>
      </div>

      <div className="space-y-2 rounded-md border border-border bg-background/60 p-3">
        <p className="text-sm font-medium">{t("导出集合包")}</p>
        <div className="grid gap-2 md:grid-cols-2">
          <input
            aria-label={t("集合包名称")}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="team"
            className="rounded-md border border-input bg-background p-2 text-sm"
          />
          <input
            aria-label={t("集合包标题")}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("团队集合包")}
            className="rounded-md border border-input bg-background p-2 text-sm"
          />
        </div>
        <input
          aria-label={t("集合包描述")}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t("可选描述")}
          className="w-full rounded-md border border-input bg-background p-2 text-sm"
        />
        <button
          type="button"
          onClick={() => void exportBundle()}
          disabled={busy || !name.trim() || !title.trim()}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          {busy ? t("处理中…") : t("导出全部技能与配方")}
        </button>
        {bundleText ? (
          <textarea
            aria-label={t("集合包 JSON")}
            value={bundleText}
            readOnly
            rows={8}
            className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
          />
        ) : null}
      </div>

      <div className="space-y-2 rounded-md border border-border bg-background/60 p-3">
        <p className="text-sm font-medium">{t("导入集合包")}</p>
        <textarea
          aria-label={t("导入集合包 JSON")}
          value={importText}
          onChange={(event) => setImportText(event.target.value)}
          rows={7}
          className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
        />
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={globalSkills}
            onChange={(event) => setGlobalSkills(event.target.checked)}
          />
          {t("技能导入到全局")}
        </label>
        <button
          type="button"
          onClick={() => void importBundle()}
          disabled={busy || !importText.trim()}
          className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          <Upload className="h-4 w-4" />
          {t("校验并导入")}
        </button>
      </div>

      <div className="space-y-2 rounded-md border border-border bg-background/60 p-3">
        <p className="text-sm font-medium">{t("从 catalog 导入")}</p>
        <div className="flex gap-2">
          <input
            aria-label={t("Catalog 地址")}
            value={catalogUrl}
            onChange={(event) => setCatalogUrl(event.target.value)}
            placeholder="https://example.com/catalog.json"
            className="min-w-0 flex-1 rounded-md border border-input bg-background p-2 text-xs"
          />
          <button
            type="button"
            onClick={() => void loadCatalog()}
            disabled={busy || !catalogUrl.trim()}
            className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {t("加载 catalog")}
          </button>
        </div>
        {catalog ? (
          <ul className="space-y-2">
            {catalog.bundles.map((entry) => (
              <li
                key={entry.name}
                className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {entry.title}
                  </span>
                  {entry.description ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {entry.description}
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  onClick={() => void importFromCatalog(entry)}
                  disabled={busy}
                  className="shrink-0 rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
                >
                  {t("导入")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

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
