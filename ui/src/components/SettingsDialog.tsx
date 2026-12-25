import { useEffect, useRef, useState } from "react";
import { errorText } from "../errors";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../platform/policy";
import { BarChart3, BookOpen, Bot, Cable, CalendarClock, Check, Copy, Cpu, FileText, FolderLock, FolderOpen, GraduationCap, History, Info, Keyboard, Languages, LayoutGrid, ListChecks, Lock, MessageSquare, Package, Palette, Puzzle, ScrollText, Search, Server, ShieldCheck, SlidersHorizontal, Smartphone, Users, Webhook, X } from "lucide-react";
import { Activity } from "lucide-react";
import { useT } from "../i18n";
import { createVersionedStorage } from "../settings/schema";
import { logError } from "../log";
import { useFeature } from "../features";
import {
  getUpdateChannel,
  setUpdateChannel,
  type UpdateChannel,
} from "../preferences";
import {
  fetchLatestRelease,
  installNativeUpdate,
  isNewerVersion,
  type ReleaseInfo,
} from "../update";
import { AgentSettings } from "./settings/AgentSettings";
import { AppSettings } from "./settings/AppSettings";
import { BackendSettings } from "./settings/BackendSettings";
import { OrchestrationPolicySettings } from "./settings/OrchestrationPolicySettings";
import { BundleSettings } from "./settings/BundleSettings";
import { AutonomySettings } from "./settings/AutonomySettings";
import { ChatSettings } from "./settings/ChatSettings";
import { ExtensionSettings } from "./settings/ExtensionSettings";
import { FeatureSettings } from "./settings/FeatureSettings";
import { PrivacySettings } from "./settings/PrivacySettings";
import { LogSettings } from "./settings/LogSettings";
import { DiagnosticsSettings } from "./settings/DiagnosticsSettings";
import { MetricsPanel } from "./settings/MetricsPanel";
import { CollaborationSettings } from "./settings/CollaborationSettings";
import { TeamAssetsSettings } from "./settings/TeamAssetsSettings";
import { SnapshotSettings } from "./settings/SnapshotSettings";
import { GeneralSettings } from "./settings/GeneralSettings";
import { HooksSettings } from "./settings/HooksSettings";
import { McpSettings } from "./settings/McpSettings";
import { ModelSettings } from "./settings/ModelSettings";
import { PairingSettings } from "./settings/PairingSettings";
import { PromptSettings } from "./settings/PromptSettings";
import { RecipeSettings } from "./settings/RecipeSettings";
import { ScheduleSettings } from "./settings/ScheduleSettings";
import { SkillSettings } from "./settings/SkillSettings";
import { WorkflowSettings } from "./settings/WorkflowSettings";
import { ClaudeAgentSettings } from "./settings/ClaudeAgentSettings";
import { ThemeSettings } from "./settings/ThemeSettings";
import { KeyboardSettings } from "./settings/KeyboardSettings";
import { WorkspaceTrustSettings } from "./settings/WorkspaceTrustSettings";
import { RemoteWorkspaceSettings } from "./settings/RemoteWorkspaceSettings";

export interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onStartRecipe?: (recipeId: string) => void;
  onOpenSession?: (sessionId: string) => void;
  workspace?: string;
  onConfigureHints?: () => void;
  initialSection?: Section;
}

export type Section =
  | "general"
  | "features"
  | "privacy"
  | "logs"
  | "diagnostics"
  | "metrics"
  | "collaboration"
  | "team-assets"
  | "snapshots"
  | "workspace"
  | "chat"
  | "agent"
  | "autonomy"
  | "prompts"
  | "models"
  | "backends"
  | "schedules"
  | "recipes"
  | "skills"
  | "workflows"
  | "bundles"
  | "subagents"
  | "extensions"
  | "mcp"
  | "hooks"
  | "apps"
  | "theme"
  | "keyboard"
  | "pairing"
  | "remote-workspace"
  | "about";

const SECTIONS = [
  {
    id: "general",
    label: "通用",
    icon: Languages,
    keywords: ["语言", "字号", "字体", "导出", "聊天宽度", "外观"],
  },
  {
    id: "theme",
    label: "主题",
    icon: Palette,
    keywords: ["主题", "配色", "外观", "深浅色", "颜色"],
  },
  {
    id: "keyboard",
    label: "快捷键",
    icon: Keyboard,
    keywords: ["快捷键", "键盘", "shortcut", "keybinding"],
  },
  {
    id: "models",
    label: "模型",
    icon: Cpu,
    keywords: ["模型", "供应商", "API", "密钥", "推理", "上下文"],
  },
  {
    id: "backends",
    label: "后端",
    icon: Cable,
    keywords: ["后端", "ACP", "外部", "Claude", "Codex", "stdio", "WebSocket"],
  },
  {
    id: "workspace",
    label: "工作区",
    icon: FolderLock,
    keywords: ["信任", "工作区", "AGENTS.md", "hooks", "插件", "MCP"],
  },
  {
    id: "schedules",
    label: "定时计划",
    icon: CalendarClock,
    keywords: ["定时", "计划", "CRON", "任务", "频率"],
  },
  {
    id: "features",
    label: "功能开关",
    icon: SlidersHorizontal,
    keywords: ["功能", "开关", "kill switch", "特性", "实验"],
  },
  {
    id: "chat",
    label: "聊天",
    icon: MessageSquare,
    keywords: ["回复", "引用", "审批", "模式", "思考", "拼写", "默认"],
  },
  {
    id: "subagents",
    label: "子代理",
    icon: Users,
    keywords: ["子代理", "agent", "代理定义", ".claude/agents"],
  },
  {
    id: "collaboration",
    label: "协作模板",
    icon: Users,
    keywords: ["协作", "模板", "plan", "execute", "review", "多阶段"],
  },
  {
    id: "agent",
    label: "Agent",
    icon: Bot,
    keywords: ["轮次", "上下文", "压缩", "工具", "超时", "自动", "TypeSafe"],
  },
  {
    id: "autonomy",
    label: "工具权限",
    icon: ShieldCheck,
    keywords: ["权限", "工具", "审批", "允许", "禁止"],
  },
  {
    id: "prompts",
    label: "提示词",
    icon: FileText,
    keywords: ["提示词", "模板", "Jinja"],
  },
  { id: "skills", label: "技能", icon: GraduationCap, keywords: ["技能", "skill"] },
  {
    id: "extensions",
    label: "扩展",
    icon: Puzzle,
    keywords: ["扩展", "extension"],
  },
  { id: "recipes", label: "配方", icon: BookOpen, keywords: ["配方", "recipe"] },
  {
    id: "workflows",
    label: "工作流",
    icon: ListChecks,
    keywords: ["工作流", "workflow", "步骤", "审批"],
  },
  {
    id: "bundles",
    label: "集合包",
    icon: Package,
    keywords: ["集合包", "bundle", "catalog", "导入", "导出"],
  },
  {
    id: "team-assets",
    label: "团队资产",
    icon: Package,
    keywords: ["团队", "资产", "导出", "导入", "MCP", "技能", "命令规则"],
  },
  {
    id: "mcp",
    label: "MCP 服务器",
    icon: Server,
    keywords: ["MCP", "服务器", "工具", "连接"],
  },
  {
    id: "hooks",
    label: "Hooks",
    icon: Webhook,
    keywords: ["Hooks", "钩子", "脚本", "事件"],
  },
  { id: "apps", label: "应用", icon: LayoutGrid, keywords: ["应用", "app"] },
  {
    id: "privacy",
    label: "隐私",
    icon: Lock,
    keywords: ["脱敏", "隐私", "正则", "日志", "通知", "安全"],
  },
  {
    id: "logs",
    label: "日志",
    icon: ScrollText,
    keywords: ["日志", "诊断", "排障", "log"],
  },
  {
    id: "diagnostics",
    label: "诊断",
    icon: Activity,
    keywords: ["诊断", "报告", "排障", "支持", "diagnostics"],
  },
  {
    id: "metrics",
    label: "本地指标",
    icon: BarChart3,
    keywords: ["指标", "用量", "成本", "统计", "metrics", "usage"],
  },
  {
    id: "snapshots",
    label: "文件快照",
    icon: History,
    keywords: ["快照", "撤销", "存储", "snapshot", "清理"],
  },
  {
    id: "remote-workspace",
    label: "远程工作区",
    icon: Server,
    keywords: ["远程", "工作区", "SSH", "remote", "workspace"],
  },
  {
    id: "pairing",
    label: "远程配对",
    icon: Smartphone,
    keywords: ["配对", "远程", "链接", "手机"],
  },
  {
    id: "about",
    label: "关于",
    icon: Info,
    keywords: ["版本", "更新", "日志", "目录", "诊断"],
  },
] as const;

export const SETTINGS_SECTIONS: Array<{ id: Section; label: string }> =
  SECTIONS.map(({ id, label }) => ({ id, label }));

const SECTION_KEY = "zoder.settingsSection";

const sectionStorage = createVersionedStorage<Section>({
  key: SECTION_KEY,
  version: 1,
  empty: () => "models",
  parse: (value) =>
    typeof value === "string" && SECTIONS.some((item) => item.id === value)
      ? (value as Section)
      : undefined,
});

function loadSection(): Section | null {
  return sectionStorage.load();
}

export function SettingsDialog({
  open,
  onClose,
  onStartRecipe,
  onOpenSession,
  workspace,
  onConfigureHints,
  initialSection,
}: SettingsDialogProps) {
  const t = useT();
  const externalBackends = useFeature("ExternalBackend");
  const terminalBackend = useFeature("TerminalBackend");
  const remoteWorkspace = useFeature("RemoteWorkspace");
  const multiBackend = useFeature("MultiBackend");
  const [section, setSection] = useState<Section>("models");
  const [navQuery, setNavQuery] = useState("");
  const contentRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: onClose,
    isEnabled: () => open,
    passthrough: ["palette.open"],
  });

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [section]);

  useEffect(() => {
    if (open) {
      setSection(initialSection ?? loadSection() ?? "models");
      setNavQuery("");
    }
  }, [open, initialSection]);

  function chooseSection(id: Section) {
    setSection(id);
    sectionStorage.save(id);
  }

  if (!open) return null;

  // NFR-007: with the flag off the section does not exist. A stored selection of
  // it (from a session where it was on) falls back to the flags page, where the
  // user can turn it back on instead of facing an empty pane.
  const hiddenSections = new Set<string>();
  if (!externalBackends && !terminalBackend) hiddenSections.add("backends");
  if (!remoteWorkspace) hiddenSections.add("remote-workspace");
  if (!multiBackend) hiddenSections.add("collaboration");
  const sections = SECTIONS.filter((item) => !hiddenSections.has(item.id));
  const activeSection: Section =
    hiddenSections.has(section) ? "features" : section;
  const active = sections.find((item) => item.id === activeSection);
  const needle = navQuery.trim().toLowerCase();
  const visibleSections = needle
    ? sections.filter(({ label, keywords }) =>
        `${t(label)} ${keywords.join(" ")}`.toLowerCase().includes(needle),
      )
    : sections;

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-4 md:p-8">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        className="app-dialog flex h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl md:flex-row"
      >
        <aside className="app-scroll flex max-h-[40vh] shrink-0 flex-col overflow-y-auto border-b border-border/70 bg-sidebar/70 md:max-h-none md:w-56 md:border-b-0 md:border-r">
          <div className="px-4 py-3">
            <h2 id="settings-dialog-title" className="text-base font-semibold">
              {t("设置")}
            </h2>
          </div>
          <div className="relative px-2 pb-2">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              aria-label={t("搜索设置")}
              value={navQuery}
              onChange={(event) => setNavQuery(event.target.value)}
              placeholder={t("搜索设置分类")}
              className="w-full rounded-md border border-input bg-background py-1 pl-7 pr-2 text-xs outline-none"
            />
          </div>
          <nav
            aria-label={t("设置分类")}
            className="flex flex-wrap gap-1 px-2 pb-2 md:flex-col"
          >
            {visibleSections.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => chooseSection(id)}
                aria-current={activeSection === id ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors ${
                  activeSection === id
                    ? "bg-card text-foreground shadow-sm ring-1 ring-border/60"
                    : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground"
                }`}
              >
                <Icon className="h-4 w-4" />
                {t(label)}
              </button>
            ))}
            {visibleSections.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {t("没有匹配的设置")}
              </p>
            ) : null}
          </nav>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex items-center justify-between border-b border-border/70 bg-background/40 px-5 py-3">
            <h3 className="text-sm font-semibold">{active ? t(active.label) : ""}</h3>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("关闭设置")}
              title={t("关闭设置")}
              className="rounded p-1 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </header>
          <div ref={contentRef} className="app-scroll min-h-0 flex-1 overflow-y-auto bg-background/30 p-5">
            {activeSection === "general" ? <GeneralSettings /> : null}
            {activeSection === "features" ? <FeatureSettings /> : null}
            {activeSection === "privacy" ? <PrivacySettings /> : null}
            {activeSection === "logs" ? <LogSettings /> : null}
            {activeSection === "diagnostics" ? <DiagnosticsSettings /> : null}
            {activeSection === "metrics" ? <MetricsPanel /> : null}
            {activeSection === "collaboration" ? (
              <CollaborationSettings />
            ) : null}
            {activeSection === "team-assets" ? <TeamAssetsSettings /> : null}
            {activeSection === "snapshots" ? <SnapshotSettings /> : null}
            {activeSection === "workspace" ? <WorkspaceTrustSettings /> : null}
            {activeSection === "chat" ? (
              <ChatSettings
                workspace={workspace}
                onConfigureHints={onConfigureHints}
              />
            ) : null}
            {activeSection === "agent" ? <AgentSettings /> : null}
            {activeSection === "autonomy" ? <AutonomySettings /> : null}
            {activeSection === "prompts" ? <PromptSettings /> : null}
            {activeSection === "models" ? <ModelSettings /> : null}
            {activeSection === "backends" && (externalBackends || terminalBackend) ? (
              <>
                <BackendSettings />
                <OrchestrationPolicySettings />
              </>
            ) : null}
            {activeSection === "schedules" ? (
              <ScheduleSettings onOpenSession={onOpenSession} />
            ) : null}
            {activeSection === "recipes" ? (
              <RecipeSettings onStart={onStartRecipe} />
            ) : null}
            {activeSection === "skills" ? <SkillSettings /> : null}
            {activeSection === "workflows" ? <WorkflowSettings /> : null}
            {activeSection === "bundles" ? <BundleSettings /> : null}
            {activeSection === "subagents" ? <ClaudeAgentSettings /> : null}
            {activeSection === "extensions" ? <ExtensionSettings /> : null}
            {activeSection === "apps" ? <AppSettings /> : null}
            {activeSection === "mcp" ? <McpSettings /> : null}
            {activeSection === "hooks" ? <HooksSettings /> : null}
            {activeSection === "theme" ? <ThemeSettings /> : null}
            {activeSection === "keyboard" ? <KeyboardSettings /> : null}
            {activeSection === "pairing" ? <PairingSettings /> : null}
            {activeSection === "remote-workspace" && remoteWorkspace ? (
              <RemoteWorkspaceSettings />
            ) : null}
            {activeSection === "about" ? <AboutSettings /> : null}
          </div>
        </div>
      </section>
    </div>
  );
}

interface DiagnosticsInfo {
  version: string;
  platform: string;
  dataDir: string;
  gooseHome: string;
  sidecarLog: string;
  sshExecutable: string | null;
}

function AboutSettings() {
  const t = useT();
  const [version, setVersion] = useState("0.1.0");
  const [versionCopied, setVersionCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [channel, setChannel] = useState<UpdateChannel>(getUpdateChannel);
  const [installError, setInstallError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfo | null>(null);
  const [copiedDiagnostics, setCopiedDiagnostics] = useState(false);
  const [result, setResult] = useState<
    | { kind: "latest"; version: string }
    | { kind: "available"; release: ReleaseInfo }
    | { kind: "error"; message: string }
    | null
  >(null);

  useEffect(() => {
    if (!getPlatformCapabilities().desktop) return;
    let cancelled = false;
    void invoke<DiagnosticsInfo>("app_diagnostics")
      .then((info) => {
        if (!cancelled) setDiagnostics(info);
      })
      .catch((error) => {
        logError("diagnostics", error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function revealPath(path: string) {
    try {
      await invoke("reveal_path", { path });
    } catch {
      // The path may no longer exist.
    }
  }

  async function copyDiagnostics() {
    if (!diagnostics) return;
    const text = [
      `Zoder ${diagnostics.version} (${diagnostics.platform})`,
      `${t("数据目录")}: ${diagnostics.dataDir}`,
      `${t("后端目录")}: ${diagnostics.gooseHome}`,
      `${t("后端日志")}: ${diagnostics.sidecarLog}`,
      `${t("SSH 可执行文件")}: ${diagnostics.sshExecutable ?? t("未找到")}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedDiagnostics(true);
      window.setTimeout(() => setCopiedDiagnostics(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  async function copyVersion() {
    try {
      await navigator.clipboard.writeText(`Zoder ${version}`);
      setVersionCopied(true);
      window.setTimeout(() => setVersionCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  useEffect(() => {
    if (!getPlatformCapabilities().desktop) return;
    void import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then((value) => setVersion(value))
      .catch((error) => logError("app-version", error));
  }, []);

  async function checkForUpdates() {
    setChecking(true);
    setResult(null);
    setInstallError(null);
    try {
      const release = await fetchLatestRelease(undefined, channel);
      setResult(
        isNewerVersion(release.version, version)
          ? { kind: "available", release }
          : { kind: "latest", version },
      );
    } catch (error) {
      setResult({
        kind: "error",
        message: errorText(error),
      });
    } finally {
      setChecking(false);
    }
  }

  async function installUpdate() {
    setInstalling(true);
    setInstallError(null);
    try {
      await installNativeUpdate(channel);
    } catch (error) {
      setInstallError(errorText(error));
    } finally {
      setInstalling(false);
    }
  }

  function changeChannel(next: UpdateChannel) {
    setChannel(next);
    setUpdateChannel(next);
    setResult(null);
    setInstallError(null);
    try {
      window.localStorage.removeItem("zoder.updateCheckedAt");
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <p className="font-medium">Zoder {version}</p>
        <button
          type="button"
          aria-label={versionCopied ? t("已复制") : t("复制")}
          title={versionCopied ? t("已复制") : t("复制")}
          onClick={() => void copyVersion()}
          className="rounded-md border border-border p-1 text-muted-foreground hover:text-foreground"
        >
          {versionCopied ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={() => void checkForUpdates()}
          disabled={checking}
          className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          {checking ? t("检查中…") : t("检查更新")}
        </button>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          <span>{t("更新通道")}</span>
          <select
            aria-label={t("更新通道")}
            value={channel}
            onChange={(event) =>
              changeChannel(event.target.value as UpdateChannel)
            }
            className="rounded-md border border-border bg-background px-1.5 py-1 text-xs"
          >
            <option value="stable">{t("稳定版")}</option>
            <option value="preview">{t("预览版")}</option>
          </select>
        </label>
      </div>
      {result?.kind === "latest" ? (
        <p className="text-xs text-muted-foreground">
          {t("已是最新版本（{version}）", { version: result.version })}
        </p>
      ) : null}
      {result?.kind === "available" ? (
        <div className="rounded-md border border-sky-500/40 bg-sky-500/10 p-3 text-xs">
          <p className="text-sm font-medium text-sky-700 dark:text-sky-300">
            {t("发现新版本 {version}", { version: result.release.version })}
          </p>
          {getPlatformCapabilities().desktop && result.release.installable ? (
            <button
              type="button"
              disabled={installing}
              onClick={() => void installUpdate()}
              className="mt-2 rounded-md border border-sky-500/50 px-2.5 py-1 text-xs text-sky-700 hover:bg-sky-500/10 disabled:opacity-50 dark:text-sky-300"
            >
              {installing ? t("正在下载并安装…") : t("下载并安装")}
            </button>
          ) : null}
          {installError ? (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {installError}
            </p>
          ) : null}
          <a
            href={result.release.url}
            target="_blank"
            rel="noreferrer"
            className="mt-1 inline-block text-sky-600 underline underline-offset-2 dark:text-sky-400"
          >
            {t("查看并下载")}
          </a>
          {result.release.notes.trim() ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {t("更新说明")}
              </summary>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-border bg-background/60 p-2 text-[11px]">
                {result.release.notes}
              </pre>
            </details>
          ) : null}
        </div>
      ) : null}
      {result?.kind === "error" ? (
        <div className="space-y-1 text-xs">
          <p role="alert" className="text-destructive">
            {result.message}
          </p>
          {result.message.includes("404") ? (
            <p className="text-muted-foreground">
              {t("仓库当前为私有，无法在线检查更新；可打开「版本发布」手动查看。")}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="space-y-2 rounded-md border border-border p-3 text-xs text-muted-foreground">
        <div className="flex items-center justify-between gap-2">
          <span>{t("运行环境")}</span>
          <span>
            {diagnostics
              ? `${diagnostics.version} · ${diagnostics.platform}`
              : version}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0">{t("数据目录")}</span>
          <span className="truncate text-right" title={diagnostics?.dataDir}>
            {diagnostics?.dataDir ?? "…"}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0">{t("后端目录")}</span>
          <span className="flex min-w-0 items-center gap-1">
            <span
              className="truncate text-right"
              title={diagnostics?.gooseHome}
            >
              {diagnostics?.gooseHome ?? "…"}
            </span>
            <button
              type="button"
              disabled={!diagnostics}
              aria-label={t("后端目录")}
              title={t("后端目录")}
              onClick={() => void revealPath(diagnostics?.gooseHome ?? "")}
              className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              <FolderOpen className="h-3 w-3" />
            </button>
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0">{t("后端日志")}</span>
          <span className="truncate text-right" title={diagnostics?.sidecarLog}>
            {diagnostics?.sidecarLog ?? "…"}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0">{t("SSH 可执行文件")}</span>
          <span
            className="truncate text-right"
            title={diagnostics?.sshExecutable ?? undefined}
          >
            {diagnostics ? (diagnostics.sshExecutable ?? t("未找到")) : "…"}
          </span>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={!diagnostics}
            onClick={() => void revealPath(diagnostics?.dataDir ?? "")}
            className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 disabled:opacity-50"
          >
            <FolderOpen className="h-3 w-3" />
            {t("打开数据目录")}
          </button>
          <button
            type="button"
            disabled={!diagnostics}
            onClick={() => void revealPath(diagnostics?.sidecarLog ?? "")}
            className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 disabled:opacity-50"
          >
            <FolderOpen className="h-3 w-3" />
            {t("打开日志")}
          </button>
          <button
            type="button"
            disabled={!diagnostics}
            onClick={() => void copyDiagnostics()}
            className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 disabled:opacity-50"
          >
            {copiedDiagnostics ? (
              <Check className="h-3 w-3" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {copiedDiagnostics ? t("已复制") : t("复制诊断信息")}
          </button>
        </div>
        <p>{t("Provider Key 保存在 Windows 凭据管理器。")}</p>
        <p>{t("保存后自动重连内置后端生效。")}</p>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <a
          href="https://github.com/zuoyunlai/Zoder"
          target="_blank"
          rel="noreferrer"
          className="text-sky-600 underline underline-offset-2 dark:text-sky-400"
        >
          {t("GitHub 仓库")}
        </a>
        <a
          href="https://github.com/zuoyunlai/Zoder/releases"
          target="_blank"
          rel="noreferrer"
          className="text-sky-600 underline underline-offset-2 dark:text-sky-400"
        >
          {t("版本发布")}
        </a>
        <a
          href="https://github.com/zuoyunlai/Zoder/issues/new/choose"
          target="_blank"
          rel="noreferrer"
          className="text-sky-600 underline underline-offset-2 dark:text-sky-400"
        >
          {t("反馈问题")}
        </a>
      </div>
    </div>
  );
}
