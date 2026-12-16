import { lazy, Suspense, useState, type ReactNode } from "react";
import {
  FileText,
  GitBranch,
  Globe,
  Home,
  ListChecks,
  MessageSquare,
  PanelRightClose,
  RefreshCw,
  Sparkles,
  Terminal,
} from "lucide-react";
import type { TranscriptItem } from "../acp/transcript";
import { turnDiffs } from "../acp/turnDiff";
import { useFeature } from "../features";
import { REMOTE_UNAVAILABLE_TEXT, useT } from "../i18n";
import { effectiveBindings } from "../shortcuts/conflicts";
import { DEFAULT_SHORTCUT_COMMANDS } from "../shortcuts/defaults";
import { ariaBinding, labeledBindingHint } from "../shortcuts/format";
import { useShortcutBindings } from "../shortcuts/store";
import { useAppStore } from "../state/store";
import { RightPanel, type RightPanelProps } from "./RightPanel";
import { DiffView } from "./DiffView";
import { GitPanel } from "./GitPanel";
import { CompanionPanel } from "./CompanionPanel";
import { SideChatPanel } from "./SideChatPanel";

const TerminalPanel = lazy(() =>
  import("./TerminalPanel").then((module) => ({
    default: module.TerminalPanel,
  })),
);

export type RightMode =
  | "home"
  | "files"
  | "browser"
  | "changes"
  | "git"
  | "companion"
  | "sidechat"
  | "terminal";

const RIGHT_MODES = [
  "home",
  "files",
  "browser",
  "changes",
  "git",
  "companion",
  "sidechat",
  "terminal",
] as const;

export function isRightMode(value: unknown): value is RightMode {
  return (
    typeof value === "string" &&
    (RIGHT_MODES as readonly string[]).includes(value)
  );
}

export interface RightDockProps extends RightPanelProps {
  mode: RightMode;
  onModeChange: (mode: RightMode) => void;
  items?: TranscriptItem[];
  onSend?: (text: string) => void;
}

const MODE_ICONS: Record<RightMode, ReactNode> = {
  home: <Home className="h-3.5 w-3.5" />,
  files: <FileText className="h-3.5 w-3.5" />,
  browser: <Globe className="h-3.5 w-3.5" />,
  changes: <ListChecks className="h-3.5 w-3.5" />,
  git: <GitBranch className="h-3.5 w-3.5" />,
  companion: <Sparkles className="h-3.5 w-3.5" />,
  sidechat: <MessageSquare className="h-3.5 w-3.5" />,
  terminal: <Terminal className="h-3.5 w-3.5" />,
};

export function RightDock({
  mode,
  onModeChange,
  items: itemsProp,
  onSend,
  previewUrl,
  onClosePreview,
  onClosePanel,
  ...panelProps
}: RightDockProps) {
  const t = useT();
  const storeItems = useAppStore((state) => state.items);
  const items = itemsProp ?? storeItems;
  const terminalEnabled = useFeature("Terminal");
  const sideChat = useAppStore((state) => state.sideChat);
  const currentId = useAppStore((state) => state.currentId);
  const openSideChat = useAppStore((state) => state.openSideChat);
  const closeSideChat = useAppStore((state) => state.closeSideChat);
  const sendSideMessage = useAppStore((state) => state.sendSideMessage);
  const cancelSideChat = useAppStore((state) => state.cancelSideChat);
  const answerSidePermission = useAppStore(
    (state) => state.answerSidePermission,
  );
  const rejectSidePermission = useAppStore(
    (state) => state.rejectSidePermission,
  );
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const isRemote = workspaceScope === "remote";
  const remoteDisabledReason = isRemote
    ? t(REMOTE_UNAVAILABLE_TEXT)
    : undefined;
  const remoteDisabledModes: RightMode[] = isRemote
    ? // `preview_open` / `prepare_workspace_html` are local-scope commands, so the
      // browser tab could only ever render a refusal (R3b F-14). The terminal tab
      // is remote-capable: its panel starts an SSH terminal when scope is remote.
      ["changes", "git", "browser"]
    : [];
  const modes: RightMode[] = [
    "files",
    "browser",
    "changes",
    "git",
    "companion",
    "sidechat",
    ...(terminalEnabled ? (["terminal"] as const) : []),
  ];
  const shortcutBindings = useShortcutBindings();

  /** Title and `aria-keyshortcuts` for a control that triggers `commandId` (FR-008). */
  function shortcutHint(commandId: string, label: string) {
    const meta = DEFAULT_SHORTCUT_COMMANDS.find(
      (command) => command.id === commandId,
    );
    const bindings = meta ? effectiveBindings(meta, shortcutBindings) : [];
    const hint = labeledBindingHint(label, bindings, t("未绑定"));
    return {
      title: hint,
      "aria-label": hint,
      // Hyphenated on purpose: React drops the camelCase aria-* keys it does not map.
      "aria-keyshortcuts":
        bindings.length > 0 ? bindings.map(ariaBinding).join(" ") : undefined,
    };
  }

  if (mode === "home" || (mode === "terminal" && !terminalEnabled)) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-sm font-semibold">{t("从这里开始")}</span>
          <CloseButton label={t("关闭右侧栏")} onClick={onClosePanel} />
        </div>
        <div className="app-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <HomeItem
            icon={<FileText className="h-4 w-4" />}
            label={t("文件")}
            hint={shortcutHint("dock.files", t("文件"))}
            onClick={() => onModeChange("files")}
          />
          <HomeItem
            icon={<Globe className="h-4 w-4" />}
            label={t("浏览器")}
            description={t("本地开发服务器预览")}
            onClick={() => onModeChange("browser")}
          />
          <HomeItem
            icon={<ListChecks className="h-4 w-4" />}
            label={t("代码变更")}
            description={isRemote ? remoteDisabledReason : undefined}
            disabled={isRemote}
            onClick={() => onModeChange("changes")}
          />
          <HomeItem
            icon={<GitBranch className="h-4 w-4" />}
            label={t("Git")}
            description={
              isRemote
                ? remoteDisabledReason
                : t("分支、变更与提交")
            }
            disabled={isRemote}
            onClick={() => onModeChange("git")}
          />
          <HomeItem
            icon={<Sparkles className="h-4 w-4" />}
            label={t("可视化")}
            description={t("智能体推送的可视化选项")}
            onClick={() => onModeChange("companion")}
          />
          <HomeItem
            icon={<MessageSquare className="h-4 w-4" />}
            label={t("侧边对话")}
            description={t("基于当前会话临时提问，关闭后丢弃")}
            onClick={() => onModeChange("sidechat")}
          />
          <HomeItem
            icon={<Terminal className="h-4 w-4" />}
            label={t("终端")}
            // The key does nothing while the feature is off (FR-012), so advertise
            // nothing either.
            hint={
              terminalEnabled
                ? shortcutHint("dock.terminal", t("终端"))
                : undefined
            }
            description={
              terminalEnabled
                ? isRemote
                  ? t("远程 SSH 终端，输出不会发送给模型")
                  : t("应用内 shell，输出不会发送给模型")
                : t("在「设置 → 功能」中开启集成终端")
            }
            disabled={!terminalEnabled}
            onClick={() => onModeChange("terminal")}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex items-start gap-1 border-b border-border/70 px-2 py-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <button
            type="button"
            aria-label={t("从这里开始")}
            title={t("从这里开始")}
            onClick={() => onModeChange("home")}
            className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Home className="h-3.5 w-3.5" />
          </button>
          {modes.map((value) => {
            const label = t(
              value === "files"
                ? "文件"
                : value === "browser"
                  ? "浏览器"
                  : value === "changes"
                    ? "代码变更"
                    : value === "git"
                      ? "Git"
                      : value === "sidechat"
                        ? "侧边对话"
                        : value === "terminal"
                          ? "终端"
                          : "可视化",
            );
            // Only the two dock tabs have a command; the rest keep a plain title.
            const dockCommandId =
              value === "files"
                ? "dock.files"
                : value === "terminal"
                  ? "dock.terminal"
                  : null;
            const modeDisabled = remoteDisabledModes.includes(value);
            return (
              <button
                key={value}
                type="button"
                disabled={modeDisabled}
                {...(dockCommandId === null
                  ? {
                      title: modeDisabled ? remoteDisabledReason : label,
                      "aria-label": label,
                    }
                  : modeDisabled
                    ? { title: remoteDisabledReason, "aria-label": label }
                    : shortcutHint(dockCommandId, label))}
                aria-pressed={mode === value}
                onClick={() => onModeChange(value)}
                className={`flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors disabled:opacity-40 ${
                  mode === value
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {MODE_ICONS[value]}
                <span className="hidden @min-[420px]:inline">{label}</span>
              </button>
            );
          })}
        </div>
        <CloseButton label={t("关闭右侧栏")} onClick={onClosePanel} />
      </div>

      {remoteDisabledModes.includes(mode) ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <p role="status" className="text-sm text-muted-foreground">
            {remoteDisabledReason}
          </p>
        </div>
      ) : mode === "files" ? (
        <RightPanel
          {...panelProps}
          previewUrl={null}
          onClosePreview={undefined}
          onClosePanel={onClosePanel}
        />
      ) : mode === "browser" ? (
        <BrowserPanel
          previewUrl={previewUrl}
          onClosePreview={onClosePreview}
        />
      ) : mode === "changes" ? (
        <ChangesPanel items={items} />
      ) : mode === "companion" ? (
        <div className="flex min-h-0 flex-1 flex-col p-2">
          <CompanionPanel
            workspace={panelProps.workspace}
            revision={items.length}
            onSend={onSend}
            fill
            empty={
              <p className="text-xs text-muted-foreground">
                {t(
                  "还没有可视化屏幕。智能体写入 .zoder/companion/screen.html 后会显示在这里。",
                )}
              </p>
            }
          />
        </div>
      ) : mode === "sidechat" ? (
        <SideChatPanel
          sideChat={sideChat}
          available={Boolean(currentId)}
          onOpen={() => void openSideChat()}
          onClose={() => void closeSideChat()}
          onSend={(text) => void sendSideMessage(text)}
          onCancel={() => void cancelSideChat()}
          onAnswerPermission={answerSidePermission}
          onRejectPermission={rejectSidePermission}
        />
      ) : mode === "terminal" ? (
        <Suspense
          fallback={
            <p className="p-3 text-xs text-muted-foreground">
              {t("启动中…")}
            </p>
          }
        >
          <TerminalPanel workspace={panelProps.workspace} />
        </Suspense>
      ) : (
        <GitPanel workspace={panelProps.workspace} />
      )}
    </div>
  );
}

function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <PanelRightClose className="h-4 w-4" />
    </button>
  );
}

/** Title plus the matching `aria-keyshortcuts` value for one control. */
interface ShortcutHint {
  title: string;
  "aria-label"?: string;
  "aria-keyshortcuts"?: string;
}

function HomeItem({
  icon,
  label,
  description,
  disabled,
  hint,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  description?: string;
  disabled?: boolean;
  hint?: ShortcutHint;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={hint?.title}
      aria-label={hint?.["aria-label"]}
      aria-keyshortcuts={hint?.["aria-keyshortcuts"]}
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:text-muted-foreground/60 disabled:hover:bg-transparent"
    >
      <span className="text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-[11px] text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function BrowserPanel({
  previewUrl,
  onClosePreview,
}: {
  previewUrl?: string | null;
  onClosePreview?: () => void;
}) {
  const t = useT();
  const [reloadKey, setReloadKey] = useState(0);
  if (!previewUrl) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t("还没有打开预览。在工具输出中点击「预览」开始。")}
      </p>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <div className="flex items-center gap-1">
        <span
          className="min-w-0 flex-1 truncate rounded border border-border bg-muted/40 px-2 py-1 font-mono text-[11px] text-muted-foreground"
          title={previewUrl}
        >
          {previewUrl}
        </span>
        <button
          type="button"
          aria-label={t("刷新预览")}
          title={t("刷新预览")}
          onClick={() => setReloadKey((value) => value + 1)}
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        {onClosePreview ? (
          <CloseButton label={t("关闭预览")} onClick={onClosePreview} />
        ) : null}
      </div>
      <iframe
        key={reloadKey}
        title={t("预览")}
        src={previewUrl}
        sandbox="allow-scripts allow-forms allow-modals"
        referrerPolicy="no-referrer"
        className="h-full min-h-0 w-full flex-1 rounded border border-border bg-white"
      />
    </div>
  );
}

function ChangesPanel({ items }: { items: TranscriptItem[] }) {
  const t = useT();
  const diffs = turnDiffs(items);
  if (diffs.length === 0) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t("本轮还没有代码变更。")}
      </p>
    );
  }
  return (
    <div className="app-scroll min-h-0 flex-1 overflow-y-auto p-3">
      <p className="mb-2 text-xs text-muted-foreground">
        {t("本轮改动 {count} 个文件", { count: diffs.length })}
      </p>
      {diffs.map((diff) => (
        <DiffView key={diff.path} {...diff} />
      ))}
    </div>
  );
}
