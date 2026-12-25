import { useEffect, useState } from "react";
import type {
  ToolListItem,
  ToolPermissionLevel,
} from "../../acp/connection";
import { useCapability } from "../../backendCapabilities";
import { getLanguage, useT } from "../../i18n";
import { useAppStore } from "../../state/store";
import { localizedToolDescription } from "../../toolDescriptions";
import { UnsupportedNotice } from "../UnsupportedNotice";

const LEVELS: ToolPermissionLevel[] = [
  "always_allow",
  "ask_before",
  "never_allow",
];

const PRESETS: Array<{
  label: string;
  match: RegExp;
  permission: ToolPermissionLevel;
}> = [
  {
    label: "只读工具允许",
    match: /read|list|search|tree|get/i,
    permission: "always_allow",
  },
  {
    label: "Shell 需询问",
    match: /shell|execute|bash|command/i,
    permission: "ask_before",
  },
  {
    label: "破坏性工具禁止",
    match: /delete|remove|rm|write|edit/i,
    permission: "never_allow",
  },
];

export function AutonomySettings() {
  const t = useT();
  const currentId = useAppStore((state) => state.currentId);
  const listTools = useAppStore((state) => state.listTools);
  const setToolPermissions = useAppStore((state) => state.setToolPermissions);
  const disabled = useCapability("tools") === "off";
  const [tools, setTools] = useState<ToolListItem[]>([]);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (disabled) return;
    if (!currentId) {
      setTools([]);
      return;
    }
    let cancelled = false;
    void listTools(currentId).then((list) => {
      if (!cancelled) setTools(list);
    });
    return () => {
      cancelled = true;
    };
  }, [currentId, listTools, disabled]);

  function levelLabel(level: ToolPermissionLevel): string {
    if (level === "always_allow") return t("始终允许");
    if (level === "never_allow") return t("禁止");
    return t("每次询问");
  }

  async function save(
    entries: Array<{ toolName: string; permission: ToolPermissionLevel }>,
  ) {
    if (entries.length === 0) return;
    setSaving(true);
    setError(null);
    const previous = tools;
    try {
      await setToolPermissions(entries);
    } catch (cause) {
      // Audit C12: the local rows were already flipped; a failed save used to
      // fail silently while the panel claimed the stricter level. Restore the
      // server-known state and surface the failure.
      setTools(previous);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  function applyPreset(preset: (typeof PRESETS)[number]) {
    const entries = tools
      .filter((tool) => preset.match.test(tool.name))
      .map((tool) => ({
        toolName: tool.name,
        permission: preset.permission,
      }));
    setTools((previous) =>
      previous.map((tool) =>
        preset.match.test(tool.name)
          ? { ...tool, permission: preset.permission }
          : tool,
      ),
    );
    void save(entries);
  }

  if (disabled) {
    return <UnsupportedNotice capability="tools" />;
  }

  if (!currentId) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("选择一个会话后可配置工具权限")}
      </p>
    );
  }

  const needle = query.trim().toLowerCase();
  const language = getLanguage();
  const filtered = tools.filter((tool) => {
    const localized = localizedToolDescription(
      tool.name,
      tool.description,
      language,
    );
    return `${tool.name} ${tool.description} ${localized}`
      .toLowerCase()
      .includes(needle);
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            disabled={saving}
            onClick={() => applyPreset(preset)}
            className="rounded-md border border-border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"
          >
            {t(preset.label)}
          </button>
        ))}
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索工具…")}
          aria-label={t("搜索工具…")}
          className="ml-auto w-48 rounded-md border border-input bg-background px-2 py-1 text-xs outline-none"
        />
      </div>
      <ul className="divide-y divide-border rounded-lg border border-border bg-background/60">
        {filtered.map((tool) => {
          const localized = localizedToolDescription(
            tool.name,
            tool.description,
            language,
          );
          return (
            <li
              key={tool.name}
              className="flex items-center gap-3 px-3 py-2 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{tool.name}</p>
                {tool.description ? (
                  <p
                    className="truncate text-xs text-muted-foreground"
                    title={
                      localized === tool.description
                        ? undefined
                        : tool.description
                    }
                  >
                    {localized}
                  </p>
                ) : null}
              </div>
              <select
                aria-label={`${tool.name} ${t("权限")}`}
                value={tool.permission ?? "ask_before"}
                disabled={saving}
                onChange={(event) => {
                  const permission = event.target
                    .value as ToolPermissionLevel;
                  setTools((previous) =>
                    previous.map((item) =>
                      item.name === tool.name
                        ? { ...item, permission }
                        : item,
                    ),
                  );
                  void save([{ toolName: tool.name, permission }]);
                }}
                className="rounded-md border border-input bg-background px-2 py-1 text-xs"
              >
                {LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {levelLabel(level)}
                  </option>
                ))}
              </select>
            </li>
          );
        })}
      </ul>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {filtered.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("未找到工具")}</p>
      ) : null}
    </div>
  );
}
