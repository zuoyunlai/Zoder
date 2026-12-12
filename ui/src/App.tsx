import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import {
  Cpu,
  Download,
  MessageSquare,
  Minimize2,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  Settings,
  ShieldCheck,
  Stethoscope,
} from "lucide-react";
import { ChatPane } from "./components/ChatPane";
import type {
  ComposerMenuAction,
  MentionEntry,
} from "./components/Composer";
import { BranchChip } from "./components/BranchChip";
import { SessionBranchChip } from "./components/SessionBranchChip";
import { ExtensionChip } from "./components/ExtensionChip";
import { WorkspaceChip } from "./components/WorkspaceChip";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { BackendStatusBanner } from "./components/BackendStatusBanner";
import { WorkspaceTrustBannerGate } from "./components/WorkspaceTrustBannerGate";
import { WorkspaceTrustDialog } from "./components/WorkspaceTrustDialog";
import { AttentionCenter } from "./components/AttentionCenter";
import { NewProjectDialog } from "./components/NewProjectDialog";
import { ArchiveManager } from "./components/ArchiveManager";
import { PermissionDialog } from "./components/PermissionDialog";
import { ElicitationDialog } from "./components/ElicitationDialog";
import { ResizeHandle } from "./components/ResizeHandle";
import { RightDock, isRightMode, type RightMode } from "./components/RightDock";
import { SessionList } from "./components/SessionList";
import { SessionRenameDialog } from "./components/SessionRenameDialog";
import {
  SettingsDialog,
  SETTINGS_SECTIONS,
  type Section,
} from "./components/SettingsDialog";
import {
  CommandPalette,
  type Command,
  type CommandHandoff,
} from "./components/CommandPalette";
import { HandoffBar } from "./components/HandoffBar";
import { GuardrailBanner } from "./components/GuardrailBanner";
import { contextPercent } from "./contextUsage";
import { evaluateGuardrails } from "./guardrails";
import { resolveHandoff } from "./handoffs";
import { StatusBar } from "./components/StatusBar";
import type { ExtensionEntry } from "./extensions";
import { useMediaQuery } from "./hooks/useMediaQuery";
import {
  fetchLatestRelease,
  isNewerVersion,
  type ReleaseInfo,
} from "./update";
import { setLanguage, useT } from "./i18n";
import { mergeSlashCommands } from "./slashCommands";
import { logError } from "./log";
import { invalidateLspCache, isDiagnosticsSource } from "./lsp";
import { errorMessage } from "./errors";
import { remoteStatus, scopedListDir } from "./remoteAdmin";
import {
  REMOTE_CHANGED_EVENT,
  remoteBannerProps,
  remoteBrowseProfileId,
  type RemoteStatusView,
} from "./remoteStatus";
import { createVersionedStorage } from "./settings/schema";
import { dispatchLocalControl, LocalControlError } from "./localControl";
import { useFeature } from "./features";
import { usePlatformCapabilities } from "./platform/policy";
import { startDictation, type DictationRecorder } from "./dictation";
import { listenForOAuthUrls } from "./oauthEvents";
import { closePreview, openPreview } from "./preview";
import { planUndo, restoreOverwritten, undoSnapshot } from "./snapshots";
import { sessionToHtml } from "./exportHtml";
import {
  isMediaKind,
  loadPreviewForFile,
  releaseWorkspaceHtml,
  releaseWorkspaceMedia,
  type FileMeta,
} from "./filePreview/registry";
import { preloadNeighborPreviews } from "./filePreview/neighbors";
import { indexWorkspaceSymbols, searchWorkspaceSymbols, updateWorkspaceFile } from "./symbols";
import { attentionKindsBySession, attentionTitleKey } from "./state/attention";
import {
  applyFontSize,
  getExportFormat,
  useChatWidth,
  useFontSize,
  useGuardrailsEnabled,
  useReplyStyle,
  useSessionBudgetUsd,
  useShowThinking,
  useSlashCommandsEnabled,
  useTurnBudgetUsd,
} from "./preferences";
import {
  createProject,
  loadProjects,
  projectForPath,
  saveProjects,
  type Project,
} from "./projects";
import { visibleProviderOptions } from "./providers";
import { applyThemeMode, loadThemeMode } from "./theme/mode";
import type { DirEntry, DirListing } from "./workspace";
import {
  archivedWorkspaceKeys,
  canonicalWorkspaceKey,
  loadArchivedWorkspaces,
  normalizeWorkspacePath,
  saveArchivedWorkspaces,
  workspaceName,
} from "./workspace";
import {
  attachmentLine,
  isTextFileName,
  textAttachment,
  type PromptAttachment,
} from "./attachments";
import {
  directoryListing,
  selectionContext,
  truncateMentionText,
} from "./contextChips";
import { sectionContext, type MarkdownSection } from "./markdownSections";
import { searchMarkdownSectionMentions } from "./markdownMentions";
import type { ComposerHandle } from "./components/Composer";
import type { FileSelection } from "./components/FilePreview";
import { useAppStore, type BackendStatus } from "./state/store";
import { useCapability } from "./backendCapabilities";
import {
  hydrateDrafts,
  loadDrafts,
  saveDrafts,
  scheduleRemoteDraftSave,
} from "./drafts";
import { setWorkspaceTrust } from "./workspaceTrust";
import { ShortcutProvider } from "./shortcuts/ShortcutProvider";
import { toPaletteCommand, useAppCommands } from "./shortcuts/useAppCommands";
import { useShortcutBindings } from "./shortcuts/store";
import { effectiveBindings } from "./shortcuts/conflicts";
import { DEFAULT_SHORTCUT_COMMANDS } from "./shortcuts/defaults";
import { ariaBinding, labeledBindingHint } from "./shortcuts/format";

interface ModeState {
  currentModeId?: string;
  availableModes?: Array<{ id: string; name: string }>;
}

interface ModelState {
  current?: string;
  options: Array<{ value: string; name: string }>;
}

function parseModes(value: unknown): ModeState | null {
  if (!value || typeof value !== "object") return null;
  const modes = value as ModeState;
  return Array.isArray(modes.availableModes) ? modes : null;
}

const EFFORT_LABELS: Record<string, string> = {
  off: "默认",
  low: "低",
  medium: "中",
  high: "高",
  max: "最高",
};

const MODE_LABELS: Record<string, string> = {
  auto: "完全权限",
  approve: "审批",
  smart_approve: "智能审批",
};

const LEFT_WIDTH_KEY = "zoder.layout.leftWidth";
const RIGHT_WIDTH_KEY = "zoder.layout.rightWidth";
const RIGHT_MODE_KEY = "zoder.layout.rightMode";

function loadRightMode(): RightMode {
  try {
    const value = window.localStorage.getItem(RIGHT_MODE_KEY);
    if (isRightMode(value)) {
      return value;
    }
  } catch {
    // Storage may be unavailable; fall back to the home menu.
  }
  return "home";
}

function widthStorage(key: string) {
  return createVersionedStorage<number>({
    key,
    version: 1,
    empty: () => 0,
    parse: (value) =>
      typeof value === "number" && Number.isFinite(value) && value > 0
        ? value
        : undefined,
  });
}

function loadWidth(
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = widthStorage(key).load();
  if (value > 0) return Math.min(max, Math.max(min, value));
  return fallback;
}

function saveWidth(key: string, value: number) {
  widthStorage(key).save(Math.round(value));
}

function parseModels(value: unknown): ModelState | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "model",
  ) as { currentValue?: string; options?: Array<{ value: string; name?: string }> } | undefined;
  if (!option?.options) return null;
  return {
    current: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      name: item.name ?? item.value,
    })),
  };
}

function parseThinkingEffort(value: unknown): {
  current?: string;
  options: Array<{ value: string; label: string }>;
} | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "thinking_effort",
  ) as
    | { currentValue?: string; options?: Array<{ value: string; name?: string }> }
    | undefined;
  if (!option?.options?.length) return null;
  return {
    current: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      label: item.name ?? item.value,
    })),
  };
}

interface ProviderState {
  currentValue?: string;
  options: Array<{ value: string; name: string }>;
}

function parseProviders(value: unknown): ProviderState | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "provider",
  ) as { currentValue?: string; options?: Array<{ value: string; name?: string }> } | undefined;
  if (!option?.options) return null;
  return {
    currentValue: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      name: item.name ?? item.value,
    })),
  };
}

const updateCheckStorage = createVersionedStorage<number>({
  key: "zoder.updateCheckedAt",
  version: 1,
  empty: () => 0,
  parse: (value) =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined,
});

export default function App() {
  const t = useT();
  const chatWidth = useChatWidth();
  const fontSize = useFontSize();
  const showThinking = useShowThinking();
  const replyStyle = useReplyStyle();
  const slashCommandsEnabled = useSlashCommandsEnabled();
  const status = useAppStore((state) => state.status);
  const backendStatus = useAppStore((state) => state.backendStatus);
  const readOnly = useAppStore((state) => state.readOnly);
  // Visible-surface gate (FR-007): `"unknown"` keeps today's behavior.
  const sessionOpsOff = useCapability("sessionOps") === "off";
  const dictationOff = useCapability("dictation") === "off";
  const platform = usePlatformCapabilities();
  const attentionCenterEnabled = useFeature("AttentionCenter");
  const contextChipsEnabled = useFeature("ContextChips");
  const elicitationEnabled = useFeature("Elicitation");
  const symbolIndexEnabled = useFeature("SymbolIndex");
  const remoteWorkspaceEnabled = useFeature("RemoteWorkspace");
  const queued = useAppStore((state) => state.queued);
  const running = useAppStore((state) => state.running);
  const sessions = useAppStore((state) => state.sessions);
  const workspace = useAppStore((state) => state.workspace);
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const workspaceTrustPrompt = useAppStore(
    (state) => state.workspaceTrustPrompt,
  );
  const workspaceTrustError = useAppStore(
    (state) => state.workspaceTrustError,
  );
  const answerWorkspaceTrust = useAppStore(
    (state) => state.answerWorkspaceTrust,
  );
  const refreshWorkspaceTrust = useAppStore(
    (state) => state.refreshWorkspaceTrust,
  );
  const currentId = useAppStore((state) => state.currentId);
  const usage = useAppStore((state) => state.usage);
  const usageBySession = useAppStore((state) => state.usageBySession);
  const guardrailsEnabled = useGuardrailsEnabled();
  const sessionBudgetUsd = useSessionBudgetUsd();
  const turnBudgetUsd = useTurnBudgetUsd();
  const contextPercentValue = contextPercent(usage);
  const currentSessionUsage = currentId ? usageBySession[currentId] ?? null : null;
  const sessionCostUsd =
    currentSessionUsage?.session.messages && currentSessionUsage.session.costKnown
      ? currentSessionUsage.session.cost
      : null;
  const turnCostUsd =
    currentSessionUsage?.turn.messages && currentSessionUsage.turn.costKnown
      ? currentSessionUsage.turn.cost
      : null;
  const guardrailEstimated = currentSessionUsage?.session.estimated ?? false;
  const guardrailWarnings = useMemo(
    () =>
      evaluateGuardrails({
        enabled: guardrailsEnabled,
        contextPercent: contextPercentValue,
        sessionCostUsd,
        turnCostUsd,
        sessionBudgetUsd,
        turnBudgetUsd,
      }),
    [
      guardrailsEnabled,
      contextPercentValue,
      sessionCostUsd,
      turnCostUsd,
      sessionBudgetUsd,
      turnBudgetUsd,
    ],
  );
  const guardrailSignature = guardrailWarnings
    .map((warning) =>
      warning.kind === "context-critical"
        ? `${warning.kind}:${Math.floor((contextPercentValue ?? 0) / 10)}`
        : `${warning.kind}:${warning.severity}`,
    )
    .join(",");
  const guardrailKey = currentId ? `${currentId}:${guardrailSignature}` : null;
  const [dismissedGuardrailKey, setDismissedGuardrailKey] = useState<
    string | null
  >(null);
  useEffect(() => {
    setDismissedGuardrailKey(null);
  }, [guardrailKey]);
  const visibleGuardrails =
    dismissedGuardrailKey === guardrailKey ? [] : guardrailWarnings;
  const contextReport = useAppStore((state) => state.contextReport);
  const listAgentMentions = useAppStore((state) => state.listAgentMentions);
  const loadContextReport = useAppStore((state) => state.loadContextReport);
  const modes = useAppStore((state) => state.modes);
  const configOptions = useAppStore((state) => state.configOptions);
  const error = useAppStore((state) => state.error);
  const remoteState = useAppStore((state) => state.remoteState);
  const remoteError = useAppStore((state) => state.remoteError);
  // The classified SSH failure, if that is what is wrong. `remoteBannerProps`
  // yields nothing while a local handshake error is already on screen, so a
  // failed local connect never gets relabelled as an SSH problem (FR-008).
  const sshBanner = remoteBannerProps({ error, remoteState, remoteError });
  const notice = useAppStore((state) => state.notice);
  const permission = useAppStore((state) => state.permission);
  const elicitation = useAppStore((state) => state.elicitation);
  const oauth = useAppStore((state) => state.oauth);
  const dismissOAuth = useAppStore((state) => state.dismissOAuth);
  const oauthDialogRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // The Escape handler only sees keys aimed inside the dialog subtree (FR-003).
    if (oauth) oauthDialogRef.current?.focus();
  }, [oauth]);
  const attention = useAppStore((state) => state.attention);
  const activateAttention = useAppStore((state) => state.activateAttention);
  const markAllAttentionRead = useAppStore(
    (state) => state.markAllAttentionRead,
  );
  const clearReadAttention = useAppStore(
    (state) => state.clearReadAttention,
  );
  const dismissAttention = useAppStore((state) => state.dismissAttention);
  const attentionBySession = useMemo(
    () => attentionKindsBySession(attention),
    [attention],
  );
  const init = useAppStore((state) => state.init);
  const newSession = useAppStore((state) => state.newSession);
  const openSession = useAppStore((state) => state.openSession);
  const renameSession = useAppStore((state) => state.renameSession);
  const forkFromMessage = useAppStore((state) => state.forkFromMessage);
  const setToolPermissions = useAppStore(
    (state) => state.setToolPermissions,
  );
  const handleBranch = useCallback(
    (itemId: string) => {
      void forkFromMessage(itemId);
    },
    [forkFromMessage],
  );
  const moveSession = useAppStore((state) => state.moveSession);
  const deleteSession = useAppStore((state) => state.deleteSession);
  const archiveSession = useAppStore((state) => state.archiveSession);
  const listExtensions = useAppStore((state) => state.listExtensions);
  const setExtensionEnabled = useAppStore(
    (state) => state.setExtensionEnabled,
  );
  const addExtension = useAppStore((state) => state.addExtension);
  const unarchiveSession = useAppStore((state) => state.unarchiveSession);
  const exportSession = useAppStore((state) => state.exportSession);
  const searchSessions = useAppStore((state) => state.searchSessions);
  const setWorkspace = useAppStore((state) => state.setWorkspace);
  const send = useAppStore((state) => state.send);
  const openSideChat = useAppStore((state) => state.openSideChat);
  const sendSideMessage = useAppStore((state) => state.sendSideMessage);
  const closeSideChat = useAppStore((state) => state.closeSideChat);
  const sideChat = useAppStore((state) => state.sideChat);
  const steer = useAppStore((state) => state.steer);
  const cancel = useAppStore((state) => state.cancel);
  const regenerate = useAppStore((state) => state.regenerate);
  const answerPermission = useAppStore((state) => state.answerPermission);
  const answerElicitation = useAppStore((state) => state.answerElicitation);
  const declineElicitation = useAppStore((state) => state.declineElicitation);
  const cancelElicitation = useAppStore((state) => state.cancelElicitation);
  const rejectPermission = useAppStore((state) => state.rejectPermission);
  const setMode = useAppStore((state) => state.setMode);
  const setModel = useAppStore((state) => state.setModel);
  const setThinkingEffort = useAppStore((state) => state.setThinkingEffort);
  const setProvider = useAppStore((state) => state.setProvider);
  const listSlashCommands = useAppStore((state) => state.listSlashCommands);
  const [slashCommands, setSlashCommands] = useState<
    Awaited<ReturnType<typeof listSlashCommands>>
  >([]);
  const composerSlashCommands = useMemo(
    () => (slashCommandsEnabled ? mergeSlashCommands(slashCommands) : []),
    [slashCommandsEnabled, slashCommands],
  );

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [configuredProviderIds, setConfiguredProviderIds] = useState<
    Set<string> | null
  >(null);
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void invoke<Array<{ id: string }>>("list_model_providers")
      .then((list) => {
        if (cancelled) return;
        setConfiguredProviderIds(
          new Set(list.map((provider) => provider.id)),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [settingsOpen]);
  const [archiveManagerOpen, setArchiveManagerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [handoff, setHandoff] = useState<{
    sourceTitle: string;
    items: CommandHandoff[];
  } | null>(null);
  useEffect(() => {
    setHandoff(null);
  }, [currentId]);
  const [settingsSection, setSettingsSection] = useState<
    Section | undefined
  >(undefined);
  const [availableRelease, setAvailableRelease] =
    useState<ReleaseInfo | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [trustExplainOpen, setTrustExplainOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>(() => loadProjects());
  const isDesktop = useMediaQuery("(min-width: 800px)") || isTauri();
  const [leftOpen, setLeftOpen] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= 1000,
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [rightOpen, setRightOpen] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= 600,
  );
  const [leftWidth, setLeftWidth] = useState(() =>
    loadWidth(LEFT_WIDTH_KEY, 256, 200, 420),
  );
  const [rightWidth, setRightWidth] = useState(() =>
    loadWidth(RIGHT_WIDTH_KEY, 288, 220, 4096),
  );
  const [rightMode, setRightMode] = useState<RightMode>(loadRightMode);
  const [previousRightMode, setPreviousRightMode] = useState<RightMode>("home");
  const terminalEnabled = useFeature("Terminal");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileLine, setFileLine] = useState<number | null>(null);
  const [fileDirty, setFileDirty] = useState(false);
  const confirmDiscardFile = useCallback(
    () => !fileDirty || window.confirm(t("放弃未保存的修改？")),
    [fileDirty, t],
  );
  const [fileEpoch, setFileEpoch] = useState(0);
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [extensionEntries, setExtensionEntries] = useState<ExtensionEntry[]>(
    [],
  );
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileImage, setFileImage] = useState<string | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [fileMeta, setFileMeta] = useState<FileMeta | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const mediaActiveRef = useRef(false);
  const htmlActiveRef = useRef(false);
  const [renameTarget, setRenameTarget] = useState<SessionInfo | null>(null);
  const [workspaceRenameTarget, setWorkspaceRenameTarget] =
    useState<Project | null>(null);
  const [archivedWorkspaces, setArchivedWorkspaces] = useState<string[]>(
    loadArchivedWorkspaces,
  );
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const [symbolIndexing, setSymbolIndexing] = useState(false);
  const indexGeneration = useRef(0);
  const [drafts, setDrafts] = useState<Record<string, string>>(loadDrafts);
  const [attachmentsBySession, setAttachmentsBySession] = useState<
    Record<string, PromptAttachment[]>
  >({});
  const draftNotice = useRef<string | null>(null);

  function notifyDraftNotice(message: string) {
    if (draftNotice.current === message) return;
    draftNotice.current = message;
    useAppStore.setState({ notice: message });
  }

  const updateSessionAttachments = useCallback(
    (items: PromptAttachment[]) => {
      const sessionId = useAppStore.getState().currentId;
      if (!sessionId) return;
      setAttachmentsBySession((previous) => ({
        ...previous,
        [sessionId]: items,
      }));
    },
    [],
  );
  const [dictation, setDictation] = useState<{
    recording: boolean;
    busy: boolean;
    message: string | null;
  }>({ recording: false, busy: false, message: null });
  const dictationRecorder = useRef<DictationRecorder | null>(null);
  const dictationSession = useRef<string | null>(null);

  useEffect(() => {
    const recorder = dictationRecorder.current;
    if (!recorder || dictationSession.current === currentId) return;
    dictationRecorder.current = null;
    dictationSession.current = null;
    setDictation({ recording: false, busy: false, message: null });
    void recorder.stop().catch(() => {});
  }, [currentId]);

  async function toggleDictation() {
    if (dictationRecorder.current) {
      const recorder = dictationRecorder.current;
      const sessionId = dictationSession.current;
      dictationRecorder.current = null;
      dictationSession.current = null;
      setDictation({ recording: false, busy: true, message: null });
      try {
        const audio = await recorder.stop();
        const text = await useAppStore
          .getState()
          .transcribeAudio(audio.base64, audio.mimeType);
        if (
          text.trim() &&
          sessionId &&
          useAppStore.getState().currentId === sessionId
        ) {
          setDrafts((previous) => ({
            ...previous,
            [sessionId]: `${previous[sessionId] ?? ""}${text}`,
          }));
        }
        setDictation({ recording: false, busy: false, message: null });
      } catch (error) {
        setDictation({
          recording: false,
          busy: false,
          message: errorMessage(error),
        });
      }
      return;
    }

    const sessionId = useAppStore.getState().currentId;
    if (!sessionId) {
      setDictation({
        recording: false,
        busy: false,
        message: "请先选择会话",
      });
      return;
    }
    setDictation({ recording: false, busy: true, message: null });
    try {
      const availability = await useAppStore
        .getState()
        .dictationAvailability();
      if (!availability.ready) {
        setDictation({
          recording: false,
          busy: false,
          message: availability.message,
        });
        return;
      }
      const recorder = await startDictation();
      if (useAppStore.getState().currentId !== sessionId) {
        void recorder.stop().catch(() => {});
        setDictation({ recording: false, busy: false, message: null });
        return;
      }
      dictationRecorder.current = recorder;
      dictationSession.current = sessionId;
      setDictation({ recording: true, busy: false, message: null });
    } catch (error) {
      dictationRecorder.current = null;
      dictationSession.current = null;
      setDictation({
        recording: false,
        busy: false,
        message: errorMessage(error),
      });
    }
  }

  useEffect(() => {
    const { dropped } = saveDrafts(drafts);
    if (dropped > 0) {
      notifyDraftNotice(t("草稿总长度超过上限，较早的草稿未保存"));
    }
    scheduleRemoteDraftSave(
      { drafts, attachments: attachmentsBySession },
      {
        onAdopt: (adopted) => {
          setDrafts((previous) => {
            const next = { ...previous };
            for (const [sessionId, value] of Object.entries(adopted)) {
              next[sessionId] = value.text;
            }
            return next;
          });
          setAttachmentsBySession((previous) => {
            const next = { ...previous };
            for (const [sessionId, value] of Object.entries(adopted)) {
              next[sessionId] = value.attachments;
            }
            return next;
          });
        },
        onError: (message) => {
          notifyDraftNotice(t("草稿保存失败：{message}", { message }));
        },
      },
    );
    // Language changes must not reschedule the debounced save.
  }, [drafts, attachmentsBySession]);

  useEffect(() => {
    let cancelled = false;
    void hydrateDrafts().then((merged) => {
      if (cancelled) return;
      setDrafts(merged.drafts);
      setAttachmentsBySession(merged.attachments);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isDesktop) {
      setLeftOpen(false);
      setRightOpen(false);
      return;
    }
    const closePanelsWhenNarrow = () => {
      if (window.innerWidth < 1000) setLeftOpen(false);
      if (window.innerWidth < 600) setRightOpen(false);
    };
    closePanelsWhenNarrow();
    window.addEventListener("resize", closePanelsWhenNarrow);
    return () => window.removeEventListener("resize", closePanelsWhenNarrow);
  }, [isDesktop]);

  function toggleLeft() {
    setLeftOpen((open) => !open);
    if (!isDesktop) setRightOpen(false);
  }

  function toggleRight() {
    setRightOpen((open) => !open);
    if (!isDesktop) setLeftOpen(false);
  }

  useEffect(() => {
    if (!workspace) return;
    // `zoder.projects` is keyed by nothing but the path, so recording a remote cwd
    // here hands the user a recent-project row that, clicked later in local scope,
    // runs `setWorkspace("/srv/project")` and writes the remote path into
    // `zoder.workspace` — the exact next-boot failure FR-011/AC-011 exists to
    // prevent. A remote session is re-entered through the remote panel, which
    // reconnects, so the entry has no local use.
    if (useAppStore.getState().workspaceScope === "remote") return;
    if (projectForPath(projects, workspace)) return;
    const next = [...projects, createProject(workspace)];
    setProjects(next);
    saveProjects(next);
  }, [workspace, projects]);

  /**
   * The tree's one data source, scoped: a live remote workspace session browses
   * through `remote_fs_list`, everything else keeps the local command.
   *
   * The profile is read from the store at call time rather than closed over, so a
   * connect or disconnect cannot leave an old closure dialling the previous session,
   * and no new subscription re-renders the tree on every remote state change.
   */
  const listDir = useCallback(
    async (relative: string): Promise<DirListing> =>
      scopedListDir(
        remoteBrowseProfileId(useAppStore.getState()),
        workspace,
        relative,
      ),
    [workspace],
  );

  const searchFiles = useCallback(
    async (query: string) =>
      invoke<string[]>("search_workspace_files", { workspace, query }),
    [workspace],
  );

  const searchMentions = useCallback(
    async (query: string) => {
      if (!isTauri() || !workspace) return [];
      const sectionResults = await searchMarkdownSectionMentions(query, {
        searchEntries: (fileQuery, limit) =>
          invoke<MentionEntry[]>("search_workspace_entries", {
            workspace,
            query: fileQuery,
            limit,
          }),
        readFile: (path) =>
          invoke<string>("read_workspace_file", {
            workspace,
            relative: path,
          }),
      });
      if (sectionResults) return sectionResults;
      const entries = await invoke<MentionEntry[]>("search_workspace_entries", {
        workspace,
        query,
        limit: 200,
      });
      let symbols: MentionEntry[] = [];
      if (query.trim() && symbolIndexEnabled) {
        try {
          symbols = (await searchWorkspaceSymbols(workspace, query)).map(
            (symbol) => ({
              name: symbol.name,
              path: symbol.file,
              isDir: false,
              kind: "symbol" as const,
              line: symbol.line,
              symbolKind: symbol.kind,
              signature: symbol.signature,
            }),
          );
        } catch (error) {
          logError("search-symbols", error);
        }
        symbols.sort(
          (left, right) =>
            left.path.localeCompare(right.path) ||
            (left.line ?? 0) - (right.line ?? 0),
        );
      }
      let agents: MentionEntry[] = [];
      if (query.trim()) {
        try {
          const needle = query.trim().toLowerCase();
          agents = (
            await listAgentMentions({
              cwd: workspace,
              sessionId: currentId ?? undefined,
            })
          )
            .filter((agent) =>
              `${agent.name} ${agent.description} ${agent.mention}`
                .toLowerCase()
                .includes(needle),
            )
            .slice(0, 20)
            .map((agent) => ({
              name: agent.name,
              path: agent.mention,
              isDir: false,
              kind: "agent" as const,
              description: agent.description,
              mention: agent.mention,
            }));
        } catch (error) {
          logError("search-agents", error);
        }
      }
      return [...agents, ...symbols, ...entries];
    },
    [workspace, currentId, listAgentMentions],
  );

  const attachMention = useCallback(
    async (entry: MentionEntry): Promise<PromptAttachment | null> => {
      if (!isTauri() || !workspace || entry.kind === "agent") return null;
      if (entry.kind === "section" && entry.section) {
        const context = sectionContext(entry.path, entry.section);
        return textAttachment({
          name: context.name,
          path: entry.path,
          text: context.text,
        });
      }
      if (entry.isDir) {
        const entries = await invoke<DirEntry[]>("list_workspace_dir", {
          workspace,
          relative: entry.path,
        });
        return textAttachment({
          name: `${entry.path}/`,
          path: entry.path,
          text: directoryListing(entry.path, entries),
        });
      }
      if (!isTextFileName(entry.path)) return null;
      const content = await invoke<string>("read_workspace_file", {
        workspace,
        relative: entry.path,
      });
      const limited = truncateMentionText(content);
      return textAttachment({
        name:
          entry.kind === "symbol" && entry.line
            ? `${entry.path}:${entry.line}`
            : entry.path,
        path: entry.path,
        text: limited.truncated
          ? `${limited.text}\n\n[内容已截断]`
          : limited.text,
      });
    },
    [workspace],
  );

  const openAttachment = useCallback((attachment: PromptAttachment) => {
    if (
      attachment.kind !== "text" ||
      !attachment.path ||
      attachment.name.endsWith("/")
    ) {
      return;
    }
    if (attachment.path !== selectedFile && !confirmDiscardFile()) {
      return;
    }
    setFileLine(attachmentLine(attachment.name));
    setSelectedFile(attachment.path);
    setRightOpen(true);
  }, [confirmDiscardFile, selectedFile]);

  function attachFileSelection(path: string, selection: FileSelection) {
    const context = selectionContext(
      path,
      selection.text,
      selection.startLine,
      selection.endLine,
    );
    composerRef.current?.addAttachments([
      textAttachment({ name: context.name, path, text: context.text }),
    ]);
    showToast(t("已将选区添加到上下文"));
  }

  function attachMarkdownSection(path: string, section: MarkdownSection) {
    const context = sectionContext(path, section);
    composerRef.current?.addAttachments([
      textAttachment({ name: context.name, path, text: context.text }),
    ]);
    showToast(
      context.truncated
        ? t("已将本节添加到上下文（已截断）")
        : t("已将本节添加到上下文"),
    );
  }

  async function undoLastTurnFiles() {
    if (!isTauri()) {
      showToast(t("撤销仅在桌面应用中可用"));
      return;
    }
    if (!workspace || !currentId) return;
    try {
      const plan = await planUndo(workspace, currentId);
      if (plan.files.length === 0) {
        showToast(t("这一轮没有可恢复的文件改动"));
        return;
      }
      const conflicts = plan.files.filter(
        (file) => file.status === "conflict",
      ).length;
      let force = false;
      if (conflicts > 0) {
        force = window.confirm(
          t("有 {count} 个文件在回合后被修改。覆盖这些改动并恢复？", {
            count: conflicts,
          }),
        );
        if (!force) return;
      }
      const result = await undoSnapshot(workspace, currentId, force);
      setFileEpoch((value) => value + 1);
      showToast(
        t("已恢复 {restored} 个文件，保留 {kept} 个用户改动", {
          restored: result.restored,
          kept: result.kept,
        }),
      );
      if (force && result.restored > 0) {
        const restore = window.confirm(
          t("已覆盖你的改动。要把覆盖前的版本放回去吗？"),
        );
        if (restore) {
          const count = await restoreOverwritten(
            workspace,
            plan.checkpointId,
          );
          setFileEpoch((value) => value + 1);
          showToast(t("已放回 {count} 个文件", { count }));
        }
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  }

  useEffect(() => {
    if (!isTauri() || !workspace) {
      setGitBranch(null);
      return;
    }
    let cancelled = false;
    void invoke<string | null>("workspace_git_branch", { workspace })
      .then((branch) => {
        if (!cancelled) setGitBranch(branch);
      })
      .catch((error) => {
        logError("git-branch", error);
        if (!cancelled) setGitBranch(null);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace]);

  useEffect(() => {
    if (!symbolIndexEnabled) {
      setSymbolIndexing(false);
      return;
    }
    if (!isTauri() || !workspace) return;
    const generation = ++indexGeneration.current;
    setSymbolIndexing(true);
    void indexWorkspaceSymbols(workspace)
      .catch((error) => logError("index-workspace", error))
      .finally(() => {
        if (indexGeneration.current === generation) setSymbolIndexing(false);
      });
  }, [workspace, symbolIndexEnabled]);

  useEffect(() => {
    if (!isTauri() || !workspace) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: number | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      unlisten = await listen<string[]>("workspace-changed", (event) => {
        const paths = Array.isArray(event.payload) ? event.payload : [];
        if (paths.length > 0 && !paths.some(isDiagnosticsSource)) return;
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          timer = undefined;
          void invalidateLspCache();
        }, 300);
      });
    })();
    return () => {
      disposed = true;
      unlisten?.();
      if (timer) window.clearTimeout(timer);
    };
  }, [workspace]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      unlisten = await listen<{
        requestId: number;
        method: string;
        params?: unknown;
      }>("local-control-request", async (event) => {
        const { requestId, method, params } = event.payload;
        try {
          const result = await dispatchLocalControl(method, params, {
            listSessions: () => useAppStore.getState().sessions,
            openSession: (id) => useAppStore.getState().openSession(id),
            sendPrompt: async (sessionId, text) => {
              const store = useAppStore.getState();
              if (sessionId && store.currentId !== sessionId) {
                await store.openSession(sessionId);
              }
              await useAppStore.getState().send(text);
            },
            answerPermission: (sessionId, optionId) =>
              useAppStore
                .getState()
                .answerPermissionForSession(sessionId, optionId),
            runSchedule: (id) => useAppStore.getState().runScheduleNow(id),
          });
          await invoke("local_control_respond", { requestId, result });
        } catch (error) {
          await invoke("local_control_respond", {
            requestId,
            error: errorMessage(error),
            errorCode:
              error instanceof LocalControlError ? error.code : -32000,
          });
        }
      });
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!symbolIndexEnabled || !isTauri() || !workspace) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let bulkTimer: number | undefined;
    const timers = new Map<string, number>();
    const sourceFile = /\.(rs|mts|cts|ts|tsx|js|jsx|mjs|cjs|py|pyi|go)$/i;

    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      unlisten = await listen<string[]>("workspace-changed", (event) => {
        const paths = Array.isArray(event.payload) ? event.payload : [];
        const changed = paths.filter((relative) => sourceFile.test(relative));
        if (changed.length === 0) return;
        if (changed.length > 20) {
          if (bulkTimer) window.clearTimeout(bulkTimer);
          bulkTimer = window.setTimeout(() => {
            bulkTimer = undefined;
            const generation = ++indexGeneration.current;
            setSymbolIndexing(true);
            void indexWorkspaceSymbols(workspace)
              .catch((error) => logError("reindex-workspace", error))
              .finally(() => {
                if (indexGeneration.current === generation) {
                  setSymbolIndexing(false);
                }
              });
          }, 1500);
          return;
        }
        for (const relative of changed) {
          const existing = timers.get(relative);
          if (existing) window.clearTimeout(existing);
          const timer = window.setTimeout(() => {
            timers.delete(relative);
            void updateWorkspaceFile(workspace, relative).catch((error) =>
              logError("update-symbols", error),
            );
          }, 300);
          timers.set(relative, timer);
        }
      });
    })();

    return () => {
      disposed = true;
      unlisten?.();
      if (bulkTimer) window.clearTimeout(bulkTimer);
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, [workspace, symbolIndexEnabled]);

  useEffect(() => {
    if (status !== "ready") return;
    let cancelled = false;
    void listExtensions()
      .then((list) => {
        if (!cancelled) {
          setExtensionEntries([...list.extensions, ...list.available]);
        }
      })
      .catch((error) => {
        logError("list-extensions", error);
      });
    return () => {
      cancelled = true;
    };
  }, [status, listExtensions]);

  const refreshExtensions = useCallback(async () => {
    const list = await listExtensions();
    setExtensionEntries([...list.extensions, ...list.available]);
  }, [listExtensions]);

  async function toggleExtension(entry: ExtensionEntry, enabled: boolean) {
    try {
      if (entry.configKey) {
        await setExtensionEnabled(entry.configKey, enabled);
      } else if (enabled) {
        await addExtension(entry.extension, true);
      }
      await refreshExtensions();
      showToast(t("扩展变更在新会话中生效"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  }

  const modeState = parseModes(modes);
  const modelState = parseModels(configOptions);
  const providerState = parseProviders(configOptions);
  const thinkingState = parseThinkingEffort(configOptions);
  const providerOptions = providerState?.options ?? [];
  const composerProviderOptions = visibleProviderOptions(
    providerOptions,
    configuredProviderIds,
    providerState?.currentValue,
  );
  const currentSession = sessions.find(
    (session) => session.sessionId === currentId,
  );
  const currentTitle =
    currentSession?.title ?? (currentId ? t("新会话") : t("未选择会话"));

  useEffect(() => {
    if (!isTauri()) return;
    void invoke("set_window_title", {
      title: currentId ? `${currentTitle} — Zoder` : "Zoder",
    }).catch((error) => logError("set-window-title", error));
  }, [currentId, currentTitle]);

  useEffect(() => {
    if (!isTauri()) return;
    const last = updateCheckStorage.load();
    if (last > 0 && Date.now() - last < 24 * 60 * 60 * 1000) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const release = await fetchLatestRelease();
          if (cancelled) return;
          const version = await import("@tauri-apps/api/app")
            .then(({ getVersion }) => getVersion())
            .catch((error) => {
              logError("app-version", error);
              return "0.1.0";
            });
          if (isNewerVersion(release.version, version)) {
            setAvailableRelease(release);
          } else {
            updateCheckStorage.save(Date.now());
          }
        } catch {
          // Offline or the repository is not reachable.
        }
      })();
    }, 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const previousStatus = useRef(status);
  useEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = status;
    if (previous !== "streaming") return;
    if (status !== "ready" && status !== "error") return;
    if (!isTauri() || document.hasFocus()) return;
    void invoke("notify_turn_done", {
      title: currentTitle,
      body: status === "error" ? t("会话出错，请查看窗口") : t("回复已完成"),
    }).catch((error) => logError("notify-turn-done", error));
  }, [status, currentTitle, t]);

  const attentionBootAt = useRef(Date.now());
  const notifiedAttention = useRef(new Set<string>());
  useEffect(() => {
    if (!isTauri()) return;
    const focused = document.hasFocus();
    const liveIds = new Set(attention.map((item) => item.id));
    for (const id of notifiedAttention.current) {
      if (!liveIds.has(id)) notifiedAttention.current.delete(id);
    }
    for (const item of attention) {
      if (item.read) continue;
      if (item.createdAt < attentionBootAt.current) continue;
      if (notifiedAttention.current.has(item.id)) continue;
      // Items seen while focused must not notify later when the window loses focus.
      notifiedAttention.current.add(item.id);
      if (focused) continue;
      const title = item.title || t(attentionTitleKey(item.kind));
      const body =
        item.kind === "permission"
          ? `${t("需要审批")}：${title}`
          : item.kind === "error"
            ? t("会话出错，请查看窗口")
            : t("回复已完成");
      void invoke("notify_turn_done", {
        title: item.summary || title,
        body,
      }).catch((error) => logError("notify-attention", error));
    }
  }, [attention, currentTitle, t]);

  useEffect(() => {
    applyFontSize(fontSize);
  }, [fontSize]);

  useEffect(() => {
    applyThemeMode(loadThemeMode());
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => {
      if (loadThemeMode() === "system") {
        applyThemeMode("system");
      }
    };
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    void init();
  }, [init]);

  // External backend status (FR-015): the initial read seeds the banner, and
  // every runtime change arrives on `backend://changed`. `applyBackendStatus`
  // resets the store when a new generation means the runtime was replaced.
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      const dispose = await listen<BackendStatus>(
        "backend://changed",
        (event) => {
          useAppStore.getState().applyBackendStatus(event.payload);
        },
      );
      // The effect may have been disposed while `listen` was in flight.
      if (disposed) {
        dispose();
        return;
      }
      unlisten = dispose;
    })();
    void invoke<BackendStatus>("backend_status")
      .then((status) => {
        if (disposed) return;
        const current = useAppStore.getState().backendStatus;
        // The seed may land after a newer event: never regress the runtime.
        if (current && current.generation >= status.generation) return;
        useAppStore.getState().applyBackendStatus(status);
      })
      .catch((error) => logError("backend-status", error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Remote workspace connection state (FR-002, FR-005). The initial read seeds the
  // banner for a session that predates this window, and the connection transitions
  // arrive on `remote://changed` — not every change, as the fallback read below
  // explains. `applyRemoteStatus` is what hands the scope over to the
  // remote directory and back again, so this effect stays a transport.
  //
  // Gated on the feature flag: with `RemoteWorkspace` off the app must not issue
  // any ssh-related call at all (FR-009 / NFR-007 / AC-009).
  useEffect(() => {
    if (!remoteWorkspaceEnabled || !isTauri()) return;
    let disposed = false;
    let eventArrived = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      const dispose = await listen<RemoteStatusView>(
        REMOTE_CHANGED_EVENT,
        (event) => {
          eventArrived = true;
          useAppStore.getState().applyRemoteStatus(event.payload);
        },
      );
      // The effect may have been disposed while `listen` was in flight.
      if (disposed) {
        dispose();
        return;
      }
      unlisten = dispose;
    })().catch((error) => logError("remote-changed", error));
    // A fallback for a session that predates this window, not an update. Events
    // carry the connection transitions, so one that lands while this read is in
    // flight is the fresher answer for them. A liveness degrade that `remote_status`
    // discovers while reading is not emitted at that moment — that writer has no app
    // handle. So for a window that has not shown a session yet (the guard below) this
    // read is the only way it learns the truth, and any other window learns it at the
    // next event (`emit_remote_changed` converges before it builds the view) or on a
    // remount. The backend effect above uses a generation counter for the same rule;
    // there is no generation on `RemoteStatusView`, so "nothing has been applied yet
    // and the store has not moved" is the guard available without a wire change.
    void remoteStatus()
      .then((status) => {
        if (disposed || eventArrived) return;
        if (useAppStore.getState().remoteState !== "idle") return;
        useAppStore.getState().applyRemoteStatus(status);
      })
      .catch((error) => logError("remote-status", error));
    return () => {
      disposed = true;
      unlisten?.();
      // Turning the flag off, or closing the window, must not leave a live session
      // behind: the panel is the only disconnect entry point and it renders `null`
      // with the flag off, so the user would be stuck on a remote directory with no
      // way out and no listener left to repair the state (FR-009 / FR-011).
      const store = useAppStore.getState();
      if (store.remoteState === "connected") void store.disconnectRemote();
    };
  }, [remoteWorkspaceEnabled]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listenForOAuthUrls((url) => {
      if (!cancelled) useAppStore.setState({ oauth: { url } });
    }).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (terminalEnabled || rightMode !== "terminal") return;
    setRightMode("home");
    try {
      window.localStorage.setItem(RIGHT_MODE_KEY, "home");
    } catch {
      // ignore
    }
  }, [rightMode, terminalEnabled]);

  useEffect(() => {
    if (terminalEnabled || !isTauri()) return;
    useAppStore.getState().clearTerminalTabs();
    void invoke("terminal_stop_all").catch(() => {
      // Stopping hidden terminals is best effort.
    });
  }, [terminalEnabled]);

  useEffect(() => {
    if (status !== "ready" && status !== "streaming") return;
    let cancelled = false;
    void listSlashCommands().then((commands) => {
      if (!cancelled) setSlashCommands(commands);
    });
    return () => {
      cancelled = true;
    };
  }, [status, currentId, workspace, listSlashCommands]);

  // A scope flip changes which filesystem `selectedFile` names — the very same string is
  // a different file on the other side. Left alone, the preview effect below re-reads it
  // against the new root, so a local selection becomes a remote body under a
  // local-looking header (and on disconnect an absolute remote path is fed to
  // `read_workspace_file`). The backend confines both, which is why nothing *else*
  // notices; dropping the selection is the honest answer (SC-003).
  useEffect(() => {
    setSelectedFile(null);
  }, [workspaceScope]);

  useEffect(() => {
    if (!selectedFile || !isTauri()) {
      setFileContent(null);
      setFileImage(null);
      setFileUrl(null);
      setFileMeta(null);
      setFileError(null);
      if (mediaActiveRef.current) {
        mediaActiveRef.current = false;
        void releaseWorkspaceMedia().catch(() => {});
      }
      if (htmlActiveRef.current) {
        htmlActiveRef.current = false;
        void releaseWorkspaceHtml().catch(() => {});
      }
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setFileContent(null);
    setFileImage(null);
    setFileUrl(null);
    setFileMeta(null);
    setFileError(null);
    // Captured once so the read and its failure path agree on which filesystem the
    // answer came from.
    const remote = remoteBrowseProfileId(useAppStore.getState());

    void loadPreviewForFile(workspace, selectedFile, {
      signal: controller.signal,
      remote,
    })
      .then(({ meta, payload }) => {
        if (cancelled) return;
        setFileMeta(meta);
        setFileContent(payload.content ?? null);
        setFileImage(payload.image ?? null);
        setFileUrl(payload.url ?? null);
        if (isMediaKind(meta.kind)) {
          mediaActiveRef.current = true;
        } else if (mediaActiveRef.current) {
          mediaActiveRef.current = false;
          void releaseWorkspaceMedia().catch(() => {});
        }
        if (meta.kind === "html") {
          htmlActiveRef.current = true;
        } else if (htmlActiveRef.current) {
          htmlActiveRef.current = false;
          void releaseWorkspaceHtml().catch(() => {});
        }
      })
      .catch((readError) => {
        if (!cancelled) {
          // A remote read rejected after the session stopped being remote is a result
          // nobody is waiting for: the panel is already re-reading locally. Without this
          // the disconnect paints the preview red with the backend's
          // "此操作只在远程工作区模式下可用" for a directory that is fine. Still browseable
          // means the refusal is the real answer (out of root, over 200 KB, not UTF-8,
          // dead channel) and the sanitized Chinese string is shown verbatim.
          //
          // The browse gate is re-checked rather than the scope, because that is what the
          // read was admitted by: `disconnectRemote` clears `remoteState` — and
          // `remoteProfileId` as well, on the branch where the stop succeeded — in its
          // closing `set`, before it awaits the scope handover, so for that whole window
          // the scope still reads "remote" while the backend is already refusing. Keying
          // on the scope alone let the refusal through.
          if (remote && !remoteBrowseProfileId(useAppStore.getState())) {
            return;
          }
          setFileError(
            readError instanceof Error ? readError.message : String(readError),
          );
          if (mediaActiveRef.current) {
            mediaActiveRef.current = false;
            void releaseWorkspaceMedia().catch(() => {});
          }
          if (htmlActiveRef.current) {
            htmlActiveRef.current = false;
            void releaseWorkspaceHtml().catch(() => {});
          }
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedFile, workspace, fileEpoch]);

  useEffect(() => {
    if (!selectedFile || !isTauri()) return;
    const controller = new AbortController();
    void preloadNeighborPreviews(workspace, selectedFile, listDir, {
      radius: 1,
      signal: controller.signal,
      // Passing the profile is what stops the fan-out: without it a single click on a
      // remote file would cost a listing of the parent plus a stat and a read for each
      // neighbour, and every one of those can open an ssh channel (`with_channel`).
      remote: remoteBrowseProfileId(useAppStore.getState()),
    });
    return () => controller.abort();
  }, [selectedFile, workspace, listDir]);

  function updateProjects(next: Project[]) {
    setProjects(next);
    saveProjects(next);
  }

  async function saveFile(content: string) {
    if (!selectedFile) return;
    await invoke("write_workspace_file", {
      workspace,
      relative: selectedFile,
      content,
    });
    setFileContent(content);
  }

  async function openSessionInProject(session: SessionInfo) {
    const path = normalizeWorkspacePath(session.cwd);
    if (path !== normalizeWorkspacePath(workspace)) {
      await setWorkspace(path);
    }
    if (
      useAppStore.getState().workspaceScope !== "remote" &&
      !projectForPath(projects, path)
    ) {
      updateProjects([...projects, createProject(path)]);
    }
    await openSession(session.sessionId);
    if (!isDesktop) setLeftOpen(false);
  }

  async function startSessionInProject(project: Project) {
    if (normalizeWorkspacePath(project.path) !== normalizeWorkspacePath(workspace)) {
      await setWorkspace(project.path);
    }
    await newSession();
    if (!isDesktop) setLeftOpen(false);
  }

  async function submitNewProject(name: string, path: string) {
    if (!confirmDiscardFile()) return;
    const canonical = await invoke<string>("create_workspace", { path });
    const existing = projectForPath(projects, canonical);
    const project = existing
      ? { ...existing, name }
      : createProject(canonical, name);
    updateProjects(
      existing
        ? projects.map((item) =>
            item.id === existing.id ? project : item,
          )
        : [...projects, project],
    );
    await setWorkspace(project.path);
    setSelectedFile(null);
  }

  async function submitRename(title: string) {
    if (!renameTarget) return;
    await renameSession(renameTarget.sessionId, title);
  }

  async function confirmDelete(session: SessionInfo) {
    const name = session.title ?? session.sessionId;
    if (!window.confirm(t("删除会话“{name}”？此操作不可恢复。", { name }))) return;
    await deleteSession(session.sessionId);
    setDrafts((previous) => {
      if (!(session.sessionId in previous)) return previous;
      const next = { ...previous };
      delete next[session.sessionId];
      return next;
    });
  }

  async function handleExport(session: SessionInfo) {
    const format = getExportFormat();
    let data: string;
    try {
      data = await exportSession(session.sessionId, format);
    } catch (error) {
      useAppStore.setState({
        error: t("读取会话导出失败：{message}", {
          message: error instanceof Error ? error.message : String(error),
        }),
      });
      return;
    }

    const title = session.title ?? session.sessionId;
    const safe =
      title
        .replace(/[\\/:*?"<>|\s]+/g, "-")
        .replace(/^-+|-+$/g, "") || "session";
    const relative = `${safe}-${session.sessionId}.${
      format === "json" ? "json" : "md"
    }`;
    try {
      await invoke("write_workspace_file", {
        workspace,
        relative,
        content: data,
      });
    } catch (error) {
      useAppStore.setState({
        error: t("写入导出文件失败：{message}", {
          message: error instanceof Error ? error.message : String(error),
        }),
      });
      return;
    }
    if (relative !== selectedFile && !confirmDiscardFile()) return;
    setSelectedFile(relative);
    setRightOpen(true);
  }

  async function buildExportHtml(session: SessionInfo) {
    const title = session.title ?? session.sessionId;
    let items = useAppStore.getState().items;
    if (session.sessionId !== currentId) {
      try {
        items = await useAppStore
          .getState()
          .loadSessionItems(session.sessionId);
      } catch (error) {
        useAppStore.setState({
          error: t("读取会话导出失败：{message}", {
            message: error instanceof Error ? error.message : String(error),
          }),
        });
        return null;
      }
    }
    const safe =
      title
        .replace(/[\\/:*?"<>|\s]+/g, "-")
        .replace(/^-+|-+$/g, "") || "session";
    const { html, truncated } = sessionToHtml({
      title,
      exportedAt: Date.now(),
      items,
    });
    return { html, truncated, safe };
  }

  async function handleExportHtml(session: SessionInfo) {
    const built = await buildExportHtml(session);
    if (!built) return;
    const relative = `${built.safe}-${session.sessionId}.html`;
    try {
      await invoke("write_workspace_file", {
        workspace,
        relative,
        content: built.html,
      });
    } catch (error) {
      useAppStore.setState({
        error: t("写入导出文件失败：{message}", {
          message: error instanceof Error ? error.message : String(error),
        }),
      });
      return;
    }
    if (built.truncated) {
      useAppStore.setState({ error: t("会话较大，HTML 导出已截断") });
    }
    if (relative !== selectedFile && !confirmDiscardFile()) return;
    setSelectedFile(relative);
    setRightOpen(true);
  }

  async function handleExportHtmlAs(session: SessionInfo) {
    if (!isTauri()) {
      showToast(t("另存为仅在桌面应用中可用"));
      return;
    }
    const built = await buildExportHtml(session);
    if (!built) return;
    try {
      const path = await invoke<string | null>("save_file_as", {
        defaultName: `${built.safe}-${session.sessionId}.html`,
        content: built.html,
        title: t("保存导出文件"),
        filterLabel: t("HTML 文件"),
      });
      if (built.truncated) {
        useAppStore.setState({ error: t("会话较大，HTML 导出已截断") });
      }
      if (path) showToast(t("已保存到 {path}", { path }));
    } catch (error) {
      useAppStore.setState({
        error: t("保存导出文件失败：{message}", {
          message: error instanceof Error ? error.message : String(error),
        }),
      });
    }
  }

  function showToast(message: string) {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2500);
  }

  async function trustWorkspaceFromBanner() {
    try {
      await setWorkspaceTrust(workspace, true);
      await refreshWorkspaceTrust();
      showToast(t("已信任；新建会话后生效"));
    } catch (error) {
      showToast(errorMessage(error));
    }
  }

  async function decideWorkspaceTrust(decision: "trusted" | "untrusted") {
    try {
      await setWorkspaceTrust(workspace, decision === "trusted");
      await refreshWorkspaceTrust();
      setTrustExplainOpen(false);
    } catch (error) {
      showToast(errorMessage(error));
    }
  }

  async function submitWorkspaceRename(title: string) {
    if (!workspaceRenameTarget) return;
    updateProjects(
      projects.map((project) =>
        project.id === workspaceRenameTarget.id
          ? { ...project, name: title }
          : project,
      ),
    );
    setWorkspaceRenameTarget(null);
  }

  async function revealWorkspace(path: string) {
    try {
      await invoke("reveal_path", { path });
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  }

  async function copyWorkspacePath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
      showToast(t("已复制目录路径"));
    } catch {
      showToast(t("复制失败"));
    }
  }

  function archiveWorkspace(path: string) {
    if (
      canonicalWorkspaceKey(path) === canonicalWorkspaceKey(workspace)
    ) {
      showToast(t("请先切换到其他工作区再归档或删除"));
      return;
    }
    const key = canonicalWorkspaceKey(path);
    const next = archivedWorkspaceKeys(archivedWorkspaces).has(key)
      ? archivedWorkspaces
      : [...archivedWorkspaces, normalizeWorkspacePath(path)];
    setArchivedWorkspaces(next);
    saveArchivedWorkspaces(next);
    showToast(t("工作区已归档"));
  }

  function deleteWorkspace(path: string) {
    const key = canonicalWorkspaceKey(path);
    const project = projects.find(
      (item) => canonicalWorkspaceKey(item.path) === key,
    );
    const name = project?.name ?? workspaceName(path);
    if (
      !window.confirm(
        t("删除工作区“{name}”？不会删除磁盘文件，会话会随工作区隐藏。", {
          name,
        }),
      )
    ) {
      return;
    }
    updateProjects(
      projects.filter(
        (item) => canonicalWorkspaceKey(item.path) !== key,
      ),
    );
    archiveWorkspace(path);
  }

  function unarchiveWorkspace(path: string) {
    const key = canonicalWorkspaceKey(path);
    const next = archivedWorkspaces.filter(
      (item) => canonicalWorkspaceKey(item) !== key,
    );
    setArchivedWorkspaces(next);
    saveArchivedWorkspaces(next);
    if (
      !projects.some(
        (item) => canonicalWorkspaceKey(item.path) === key,
      )
    ) {
      updateProjects([
        ...projects,
        createProject(normalizeWorkspacePath(path)),
      ]);
    }
  }

  const archivedSet = archivedWorkspaceKeys(archivedWorkspaces);
  const visibleProjects = projects.filter(
    (project) => !archivedSet.has(canonicalWorkspaceKey(project.path)),
  );
  const visibleSessions = sessions.filter(
    (session) => !archivedSet.has(canonicalWorkspaceKey(session.cwd)),
  );
  const currentSessionIndex = visibleSessions.findIndex(
    (session) => session.sessionId === currentId,
  );

  // Sidebar controls advertise their keys here; the palette rows below read the
  // same override snapshot (FR-008/R22).
  const shortcutBindings = useShortcutBindings();

  /** Title and `aria-keyshortcuts` for a control that triggers `commandId` (FR-008). */
  function shortcutHint(commandId: string, label: string) {
    const meta = DEFAULT_SHORTCUT_COMMANDS.find(
      (command) => command.id === commandId,
    );
    const bindings = meta ? effectiveBindings(meta, shortcutBindings) : [];
    return {
      title: labeledBindingHint(label, bindings, t("未绑定")),
      // Hyphenated on purpose: React drops the camelCase aria-* keys it does not map.
      "aria-keyshortcuts":
        bindings.length > 0 ? bindings.map(ariaBinding).join(" ") : undefined,
    };
  }

  const leftPanel = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-border/70 px-3 py-2">
        <span className="flex min-w-0 items-center gap-2">
          <img
            src="/zoder.svg"
            alt=""
            aria-hidden="true"
            className="h-5 w-5 shrink-0"
          />
          <span className="truncate text-sm font-semibold tracking-tight">
            Zoder
          </span>
        </span>
        <button
          type="button"
          onClick={() => setLeftOpen(false)}
          aria-label={t("收起左侧栏")}
          {...shortcutHint("sidebar.toggle", t("收起左侧栏"))}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>
      <SessionList
        projects={visibleProjects}
        sessions={visibleSessions}
        currentId={currentId}
        activePath={workspace}
        onOpen={(session) => void openSessionInProject(session)}
        onNewSession={(project) => void startSessionInProject(project)}
        onRename={(session) => setRenameTarget(session)}
        onDelete={(session) => void confirmDelete(session)}
        onExport={(session) => void handleExport(session)}
        onExportHtml={(session) => void handleExportHtml(session)}
        onExportHtmlAs={(session) => void handleExportHtmlAs(session)}
        onArchive={(session) => void archiveSession(session.sessionId)}
        onNewProject={() => setNewProjectOpen(true)}
        onSearchSessions={(query) => searchSessions(query)}
        onRenameWorkspace={(project) => setWorkspaceRenameTarget(project)}
        onRevealWorkspace={(path) => void revealWorkspace(path)}
        onCopyWorkspace={(path) => void copyWorkspacePath(path)}
        onOpenWorkspace={(path) => void setWorkspace(path)}
        onArchiveWorkspace={archiveWorkspace}
        onDeleteWorkspace={deleteWorkspace}
        archivedWorkspaces={archivedWorkspaces}
        onManageArchives={() => setArchiveManagerOpen(true)}
        workspaces={visibleProjects.map((project) => ({
          name: project.name,
          path: project.path,
        }))}
        onMoveSession={(sessionId, path) => void moveSession(sessionId, path)}
        streamingId={status === "streaming" ? currentId : null}
        runningIds={running}
        attentionBySession={attentionBySession}
        canCreateProject={platform.workspaceFiles}
      />
      {isTauri() ? (
        <div className="border-t border-border p-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label={t("设置")}
            {...shortcutHint("app.settings", t("设置"))}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Settings className="h-4 w-4" />
            {t("设置")}
          </button>
        </div>
      ) : null}
    </div>
  );

  async function startPreview(port: number) {
    const target = await openPreview(port);
    if (!target) {
      showToast(t("预览仅在桌面应用中可用"));
      return;
    }
    setPreviewUrl(target.url);
    setRightMode("browser");
    try {
      window.localStorage.setItem(RIGHT_MODE_KEY, "browser");
    } catch {
      // ignore
    }
    setRightOpen(true);
  }

  function stopPreview() {
    setPreviewUrl(null);
    void closePreview();
  }

  function closeRightPanel() {
    setRightOpen(false);
    if (sideChat) void closeSideChat();
  }

  async function openSideQuestion(question?: string) {
    await openSideChat();
    setRightMode("sidechat");
    try {
      window.localStorage.setItem(RIGHT_MODE_KEY, "sidechat");
    } catch {
      // ignore
    }
    setRightOpen(true);
    if (question) await sendSideMessage(question);
  }

  const rightPanel = (
    <RightDock
      workspace={workspace}
      listDir={listDir}
      selectedFile={selectedFile}
      fileContent={fileContent}
      fileImage={fileImage}
      fileUrl={fileUrl}
      fileMeta={fileMeta}
      fileError={fileError}
      initialLine={fileLine}
      onOpenFile={(path) => {
        if (path !== selectedFile && !confirmDiscardFile()) return;
        setFileLine(null);
        setSelectedFile(path);
      }}
      onFileDirtyChange={setFileDirty}
      onCloseFile={() => setSelectedFile(null)}
      onClosePanel={closeRightPanel}
      onSaveFile={platform.workspaceFiles ? saveFile : undefined}
      onAttachSelection={attachFileSelection}
      onAttachSection={attachMarkdownSection}
      onSearchFiles={platform.fileSearch ? searchFiles : undefined}
      previewUrl={previewUrl}
      onClosePreview={stopPreview}
      onSend={(text) => void send(text, [])}
      desktop={isDesktop}
      platform={platform}
      mode={rightMode}
      onModeChange={(mode) => {
        setRightMode(mode);
        if (mode === "sidechat") void openSideChat();
        try {
          window.localStorage.setItem(RIGHT_MODE_KEY, mode);
        } catch {
          // ignore
        }
      }}
    />
  );

  const currentProviderName =
    providerState?.options.find(
      (provider) => provider.value === providerState.currentValue,
    )?.name ?? providerState?.currentValue;

  async function configureHints() {
    if (!workspace) return;
    // This flow creates `.goosehints` when the read fails. Both commands are
    // local-scope guarded (workspace.rs:929/1001), so remote scope cannot corrupt a
    // remote tree — but the user would be shown a raw backend refusal for a file the
    // panel is about to write. Stop before the read instead.
    if (useAppStore.getState().workspaceScope === "remote") {
      showToast(t("远程工作区模式下此功能不可用"));
      return;
    }
    try {
      try {
        await invoke("read_workspace_file", {
          workspace,
          relative: ".goosehints",
        });
      } catch {
        await invoke("write_workspace_file", {
          workspace,
          relative: ".goosehints",
          content: "# 项目提示\n",
        });
      }
    } catch (error) {
      useAppStore.setState({
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (!confirmDiscardFile()) return;
    setSettingsOpen(false);
    setSelectedFile(".goosehints");
    setRightOpen(true);
  }

  const composerChips = (
    <>
      <WorkspaceChip
        workspace={workspace}
        recent={projects.map((project) => project.path)}
        onSelect={async (path) => {
          if (!confirmDiscardFile()) return;
          await setWorkspace(path);
          setSelectedFile(null);
        }}
        onError={showToast}
      />
      {gitBranch ? (
        <span className="hidden @min-[560px]:flex">
          <BranchChip
            workspace={workspace}
            branch={gitBranch}
            onSwitched={(next) => {
              setGitBranch(next);
              showToast(t("已切换到分支 {branch}", { branch: next }));
            }}
            onError={(message) => showToast(message)}
          />
        </span>
      ) : null}
      {extensionEntries.length > 0 ? (
        <span className="hidden @min-[560px]:flex">
          <ExtensionChip
            entries={extensionEntries}
            onToggle={toggleExtension}
            onManage={() => {
              setSettingsSection("extensions");
              setSettingsOpen(true);
            }}
          />
        </span>
      ) : null}
    </>
  );

  const composerMode = modeState?.currentModeId
    ? {
        label: t(
          MODE_LABELS[modeState.currentModeId] ??
            modeState.availableModes?.find(
              (mode) => mode.id === modeState.currentModeId,
            )?.name ??
            modeState.currentModeId,
        ),
        options: (modeState.availableModes ?? []).map((mode) => ({
          value: mode.id,
          label: t(MODE_LABELS[mode.id] ?? mode.name),
        })),
        onSelect: (id: string) => void setMode(id),
      }
    : undefined;

  const composerModel =
    providerState && modelState
      ? {
          providerLabel: currentProviderName ?? "",
          modelLabel:
            modelState.options.find(
              (item) => item.value === modelState.current,
            )?.name ??
            modelState.current ??
            "",
          providers: composerProviderOptions.map((provider) => ({
            value: provider.value,
            label: provider.name,
          })),
          models: modelState.options.map((item) => ({
            value: item.value,
            label: item.name,
          })),
          onSelectProvider: (value: string) => void setProvider(value),
          onSelectModel: (value: string) => void setModel(value),
          effort: thinkingState
            ? {
                label: t(
                  EFFORT_LABELS[thinkingState.current ?? ""] ??
                    thinkingState.options.find(
                      (item) => item.value === thinkingState.current,
                    )?.label ??
                    thinkingState.current ??
                    "",
                ),
                options: thinkingState.options.map((item) => ({
                  value: item.value,
                  label: t(EFFORT_LABELS[item.value] ?? item.label),
                })),
                onSelect: (value: string) => void setThinkingEffort(value),
              }
            : undefined,
        }
      : undefined;

  function insertCommand(name: string) {
    if (!currentId) return;
    setDrafts((previous) => ({
      ...previous,
      [currentId]: `/${name} `,
    }));
  }

  function appendCommand(name: string) {
    if (!currentId) return;
    setDrafts((previous) => {
      const existing = previous[currentId] ?? "";
      return {
        ...previous,
        [currentId]: existing ? `${existing}\n/${name} ` : `/${name} `,
      };
    });
  }

  const quoteMessage = useCallback(
    (text: string) => {
      if (!currentId) return;
      setDrafts((previous) => {
        const existing = previous[currentId] ?? "";
        const quoted = text
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
        const next = existing ? `${existing}\n${quoted}\n` : `${quoted}\n`;
        return { ...previous, [currentId]: next };
      });
    },
    [currentId],
  );
  const regenerateLast = useCallback(() => {
    void regenerate();
  }, [regenerate]);
  const switchToApprove = useCallback(() => {
    void setMode("approve");
  }, [setMode]);

  const composerMenuActions: ComposerMenuAction[] = [
    {
      id: "compact",
      group: "command",
      icon: <Minimize2 className="h-4 w-4" />,
      label: t("压缩"),
      hint: "compact",
      description: t("压缩以上对话内容"),
      onSelect: () => insertCommand("compact"),
    },
    {
      id: "permission",
      group: "command",
      icon: <ShieldCheck className="h-4 w-4" />,
      label: t("权限"),
      hint: "permission",
      description: t("切换权限预设"),
    },
    {
      id: "model",
      group: "command",
      icon: <Cpu className="h-4 w-4" />,
      label: t("模型"),
      hint: "model",
      description: t("选择本会话使用的模型"),
    },
    {
      id: "export",
      group: "command",
      icon: <Download className="h-4 w-4" />,
      label: t("下载日志"),
      hint: "export",
      description: t("将当前会话导出到工作区"),
      onSelect: () => {
        if (currentSession) void handleExport(currentSession);
      },
    },
    {
      id: "doctor",
      group: "command",
      icon: <Stethoscope className="h-4 w-4" />,
      label: "doctor",
      description: t("对插件运行 doctor 检查"),
      onSelect: () => insertCommand("doctor"),
    },
  ];
  // The export entry reaches a sessionOps backend call; hide it when the
  // family is off (the other entries are local prompt insertions).
  const visibleComposerMenuActions = sessionOpsOff
    ? composerMenuActions.filter((action) => action.id !== "export")
    : composerMenuActions;

  // The palette and the shortcut dispatcher (T007) read one command definition, so a
  // row's title, section and key hint cannot drift between the two surfaces (R22/R23).
  const appCommands = useAppCommands(
    {
      // Toggle, so the palette row, Ctrl+, and the dispatcher all match (FR-007/AC-008).
      openSettings: () => setSettingsOpen((open) => !open),
      newSession,
      togglePalette: () => setPaletteOpen((open) => !open),
      toggleSidebar: toggleLeft,
      // Guards the Terminal feature, then opens the dock and remembers the mode.
      openTerminalDock: () => {
        if (!terminalEnabled) return;
        setRightOpen(true);
        setRightMode("terminal");
        try {
          window.localStorage.setItem(RIGHT_MODE_KEY, "terminal");
        } catch {
          // ignore
        }
      },
      // The composer's stop button and Escape run the same store action (FR-002).
      stopStreaming: () => {
        void cancel();
      },
      // T020: navigate the visible session list (Alt+Arrow).
      prevSession: () => {
        if (currentSessionIndex <= 0) return;
        void openSession(visibleSessions[currentSessionIndex - 1].sessionId);
      },
      nextSession: () => {
        if (
          currentSessionIndex === -1 ||
          currentSessionIndex >= visibleSessions.length - 1
        ) return;
        void openSession(visibleSessions[currentSessionIndex + 1].sessionId);
      },
      // T020: toggle the files dock (Ctrl+Shift+E), remembering the previous mode.
      toggleFilesDock: () => {
        if (rightMode === "files") {
          setRightMode(previousRightMode);
        } else {
          setPreviousRightMode(rightMode);
          setRightMode("files");
          setRightOpen(true);
        }
      },
      // T020: open the rename dialog for the current session (F2).
      renameSession: () => {
        if (!currentSession) return;
        setRenameTarget(currentSession);
      },
    },
    // FR-012/AC-012: with the Terminal feature off, dock.terminal is unreachable from
    // both the dispatcher and the palette. `terminalEnabled` is a render input, so the
    // gate closure is fresh each render; the action's own guard stays as defence-in-depth.
    {
      openTerminalDock: () => terminalEnabled,
      // FR-012: Escape only stops a running turn; idle presses stay unhandled (NFR-001).
      stopStreaming: () => status === "streaming",
      // T020: prev/next disabled at the boundary and while streaming.
      prevSession: () => currentSessionIndex > 0 && status !== "streaming",
      nextSession: () =>
        currentSessionIndex !== -1 &&
        currentSessionIndex < visibleSessions.length - 1 &&
        status !== "streaming",
      // T020: rename requires a current session.
      renameSession: () => !!currentSession,
    },
  );
  const appPaletteRows = appCommands.map((command) =>
    toPaletteCommand(command, shortcutBindings),
  );

  const paletteCommands: Command[] = [
    ...appPaletteRows,
    ...SETTINGS_SECTIONS.map((section) => ({
      id: `settings.${section.id}`,
      title: t("设置：{label}", { label: t(section.label) }),
      keywords: ["settings", section.id],
      section: "设置",
      run: () => {
        setSettingsSection(section.id);
        setSettingsOpen(true);
      },
    })),
    {
      id: "language.zh",
      title: "切换到中文",
      keywords: ["language", "chinese", "中文"],
      section: "语言",
      handoffs: [{ label: "Switch to English", commandId: "language.en" }],
      run: () => setLanguage("zh"),
    },
    {
      id: "language.en",
      title: "Switch to English",
      keywords: ["language", "english"],
      section: "语言",
      handoffs: [{ label: "切换到中文", commandId: "language.zh" }],
      run: () => setLanguage("en"),
    },
  ];
  if (currentSession) {
    paletteCommands.push({
      id: "session.export",
      title: "导出当前会话",
      keywords: ["export", "markdown", "json"],
      section: "会话",
      capability: "sessionOps",
      handoffs: [{ label: "导出为 HTML", commandId: "session.exportHtml" }],
      run: () => void handleExport(currentSession),
    });
    paletteCommands.push({
      id: "session.exportHtml",
      title: "导出为 HTML",
      keywords: ["export", "html", "share"],
      section: "会话",
      handoffs: [{ label: "导出当前会话", commandId: "session.export" }],
      run: () => void handleExportHtml(currentSession),
    });
    paletteCommands.push({
      id: "session.exportHtmlAs",
      title: "导出为 HTML 到…",
      keywords: ["export", "html", "save", "另存为"],
      section: "会话",
      handoffs: [{ label: "导出为 HTML", commandId: "session.exportHtml" }],
      run: () => void handleExportHtmlAs(currentSession),
    });
  }

  function runHandoff(item: CommandHandoff) {
    setHandoff(null);
    const resolution = resolveHandoff(item, paletteCommands);
    if (resolution.command) {
      void resolution.command.run();
      if (resolution.command.handoffs?.length) {
        setHandoff({
          sourceTitle: resolution.command.title,
          items: resolution.command.handoffs,
        });
      }
      return;
    }
    const prompt = resolution.prompt;
    if (!prompt || !currentId || readOnly) return;
    if (resolution.send) {
      void send(prompt, []);
      return;
    }
    setDrafts((previous) => {
      const existing = previous[currentId] ?? "";
      return {
        ...previous,
        [currentId]: existing ? `${existing}\n${prompt}` : prompt,
      };
    });
  }

  return (
    <ShortcutProvider commands={appCommands}>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {isDesktop && leftOpen ? (
            <>
              <aside
                style={{ width: leftWidth }}
                className="flex shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
              >
                {leftPanel}
              </aside>
              <ResizeHandle
                side="left"
                width={leftWidth}
                min={200}
                max={420}
                label={t("调整左侧栏宽度")}
                onChange={(value) => {
                  setLeftWidth(value);
                  saveWidth(LEFT_WIDTH_KEY, value);
                }}
              />
            </>
          ) : null}
          {!isDesktop && leftOpen ? (
            <>
              <div
                className="app-overlay fixed inset-0 z-30"
                onClick={() => setLeftOpen(false)}
              />
              <aside className="fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-2xl">
                {leftPanel}
              </aside>
            </>
          ) : null}

          <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <header className="relative z-20 flex items-center gap-2 border-b border-border/70 bg-background/80 px-4 py-2.5 backdrop-blur-sm">
              <button
                type="button"
                onClick={toggleLeft}
                aria-label={leftOpen ? t("收起左侧栏") : t("打开左侧栏")}
                {...shortcutHint(
                  "sidebar.toggle",
                  leftOpen ? t("收起左侧栏") : t("打开左侧栏"),
                )}
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <PanelLeft className="h-4 w-4" />
              </button>
              <h1
                className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-tight"
                title={currentTitle}
              >
                {currentTitle}
              </h1>
              {attentionCenterEnabled ? (
                <AttentionCenter
                  items={attention}
                  sessions={sessions}
                  onActivate={(id) => void activateAttention(id)}
                  onMarkAllRead={markAllAttentionRead}
                  onClearRead={clearReadAttention}
                  onDismiss={dismissAttention}
                />
              ) : null}
              {currentSession ? (
                <SessionBranchChip
                  session={currentSession}
                  sessions={sessions}
                  onOpen={(id) => void openSession(id)}
                />
              ) : null}
              {availableRelease ? (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsSection("about");
                    setSettingsOpen(true);
                  }}
                  className="shrink-0 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-700 dark:text-sky-300"
                >
                  {t("新版本 {version}", {
                    version: availableRelease.version,
                  })}
                </button>
              ) : null}
              <button
                type="button"
                onClick={toggleRight}
                aria-label={rightOpen ? t("收起右侧栏") : t("打开右侧栏")}
                title={rightOpen ? t("收起右侧栏") : t("打开右侧栏")}
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <PanelRight className="h-4 w-4" />
              </button>
            </header>

            <BackendStatusBanner
              status={backendStatus}
              onRetry={() => void useAppStore.getState().retryBackend()}
              onRestoreBundled={() =>
                void useAppStore.getState().restoreBundledBackend()
              }
            />

            <ConnectionBanner
              status={status}
              error={error}
              errorType={sshBanner.errorType}
              errorDetails={sshBanner.errorDetails}
              onReconnect={() => void init()}
            />

            <WorkspaceTrustBannerGate
              onTrust={() => void trustWorkspaceFromBanner()}
              onExplain={() => setTrustExplainOpen(true)}
            />

            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {visibleGuardrails.length > 0 ? (
                <GuardrailBanner
                  warnings={visibleGuardrails}
                  contextPercent={contextPercentValue}
                  sessionCostUsd={sessionCostUsd}
                  turnCostUsd={turnCostUsd}
                  sessionBudgetUsd={sessionBudgetUsd}
                  turnBudgetUsd={turnBudgetUsd}
                  estimated={guardrailEstimated}
                  onCompact={() => appendCommand("compact")}
                  onNewSession={() => void newSession()}
                  onDismiss={() => setDismissedGuardrailKey(guardrailKey)}
                />
              ) : null}
              {handoff ? (
                <HandoffBar
                  sourceTitle={handoff.sourceTitle}
                  items={handoff.items}
                  onRun={runHandoff}
                  onDismiss={() => setHandoff(null)}
                />
              ) : null}
              {currentId ? (
                <ChatPane
                  key={currentId ?? "no-session"}
                  notice={notice}
                  streaming={status === "streaming"}
                  readOnly={readOnly}
                  queued={queued}
                  draft={drafts[currentId] ?? ""}
                  attachments={
                    currentId ? attachmentsBySession[currentId] ?? [] : []
                  }
                  onAttachmentsChange={updateSessionAttachments}
                  chips={contextChipsEnabled ? composerChips : undefined}
                  mode={composerMode}
                  model={composerModel}
                  menuActions={visibleComposerMenuActions}
                  composerRef={composerRef}
                  contentWidth={chatWidth}
                  showThinking={showThinking}
                  commands={composerSlashCommands}
                  commandsDisabled={!slashCommandsEnabled}
                  onSideChat={(question) => void openSideQuestion(question)}
                  onNewSession={() => void newSession()}
                  detailedTools={replyStyle === "detailed"}
                  onQuote={quoteMessage}
                  searchMentions={
                    platform.workspaceFiles ? searchMentions : undefined
                  }
                  attachMention={
                    platform.workspaceFiles ? attachMention : undefined
                  }
                  onOpenAttachment={openAttachment}
                  dictation={dictationOff ? undefined : dictation}
                  onToggleDictation={
                    dictationOff ? undefined : () => void toggleDictation()
                  }
                  onDraftChange={(text) =>
                    setDrafts((previous) => ({
                      ...previous,
                      [currentId]: text,
                    }))
                  }
                  onSend={(text, attachments) =>
                    void send(text, attachments)
                  }
                  onSteer={(text, attachments) =>
                    void steer(text, attachments)
                  }
                  onCancel={() => void cancel()}
                  onBranch={
                    status === "streaming" ||
                    (currentId !== null && running.includes(currentId))
                      ? undefined
                      : handleBranch
                  }
                  onRegenerate={sessionOpsOff ? undefined : regenerateLast}
                  onAlwaysAllowTool={(toolName) =>
                    void setToolPermissions([
                      { toolName, permission: "always_allow" },
                    ])
                  }
                  onPreviewTool={(port) => void startPreview(port)}
                  onUndoFiles={
                    isTauri() ? () => void undoLastTurnFiles() : undefined
                  }
                  onSwitchToApprove={
                    modeState?.availableModes?.some(
                      (mode) => mode.id === "approve",
                    )
                      ? switchToApprove
                      : undefined
                  }
                />
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                  <span className="grid h-14 w-14 place-items-center rounded-2xl border border-border/70 bg-card shadow-[var(--shadow-raised)]">
                    <MessageSquare className="h-6 w-6 text-primary/70" />
                  </span>
                  <span className="font-medium text-foreground">
                    {t("选择或新建会话开始")}
                  </span>
                  <span className="text-xs">{t("在左侧选择工作区并新建会话")}</span>
                </div>
              )}
            </div>
          </main>

          {isDesktop && rightOpen ? (
            <>
              <ResizeHandle
                side="right"
                width={rightWidth}
                min={220}
                max={Number.POSITIVE_INFINITY}
                label={t("调整右侧栏宽度")}
                onChange={(value) => {
                  setRightWidth(value);
                  saveWidth(RIGHT_WIDTH_KEY, value);
                }}
              />
              <aside
                style={{ width: rightWidth }}
                className="flex shrink-0 flex-col overflow-hidden border-l border-sidebar-border bg-sidebar text-sidebar-foreground"
              >
                {rightPanel}
              </aside>
            </>
          ) : null}
          {!isDesktop && rightOpen ? (
            <>
              <div
                className="app-overlay fixed inset-0 z-30"
                onClick={closeRightPanel}
              />
              <aside className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-[85vw] flex-col overflow-hidden border-l border-sidebar-border bg-sidebar text-sidebar-foreground shadow-2xl">
                {rightPanel}
              </aside>
            </>
          ) : null}
        </div>

        <StatusBar
          status={status}
          provider={
            providerOptions.find(
              (option) => option.value === providerState?.currentValue,
            )?.name ?? providerState?.currentValue
          }
          model={modelState?.current}
          usage={usage}
          sessionUsage={
            currentId ? (usageBySession[currentId] ?? null) : null
          }
          contextReport={contextReport}
          onLoadContextReport={() => void loadContextReport()}
          sessionId={currentId}
          indexing={symbolIndexing}
          onUndoFiles={
            isTauri() ? () => void undoLastTurnFiles() : undefined
          }
        />

        <SettingsDialog
          open={settingsOpen}
          initialSection={settingsSection}
          workspace={workspace}
          onConfigureHints={() => void configureHints()}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsSection(undefined);
          }}
          onStartRecipe={(recipeId) => {
            setSettingsOpen(false);
            void newSession(recipeId);
          }}
          onOpenSession={(sessionId) => {
            setSettingsOpen(false);
            void openSession(sessionId);
          }}
        />
        <CommandPalette
          open={paletteOpen}
          commands={paletteCommands}
          onClose={() => setPaletteOpen(false)}
          onCommandRun={(command) => {
            setHandoff(
              command.handoffs?.length
                ? { sourceTitle: command.title, items: command.handoffs }
                : null,
            );
          }}
        />
        <NewProjectDialog
          open={newProjectOpen}
          onClose={() => setNewProjectOpen(false)}
          onSubmit={submitNewProject}
        />
        <ArchiveManager
          open={archiveManagerOpen}
          onClose={() => setArchiveManagerOpen(false)}
          sessions={sessions}
          projects={projects}
          archivedWorkspaces={archivedWorkspaces}
          onOpenSession={(session) => void openSessionInProject(session)}
          onUnarchiveSession={(session) => void unarchiveSession(session.sessionId)}
          onDeleteSession={(session) => void confirmDelete(session)}
          onUnarchiveWorkspace={unarchiveWorkspace}
        />
        <WorkspaceTrustDialog
          open={workspaceTrustPrompt !== null}
          path={workspaceTrustPrompt?.path ?? ""}
          error={workspaceTrustError}
          onDecide={(decision) => void answerWorkspaceTrust(decision)}
          onCancel={() => void answerWorkspaceTrust("cancelled")}
        />
        <WorkspaceTrustDialog
          open={trustExplainOpen && workspaceTrustPrompt === null}
          path={workspace}
          onDecide={(decision) => void decideWorkspaceTrust(decision)}
          onCancel={() => setTrustExplainOpen(false)}
        />
        <SessionRenameDialog
          open={renameTarget !== null}
          initialTitle={renameTarget?.title ?? ""}
          onClose={() => setRenameTarget(null)}
          onSubmit={submitRename}
        />
        <SessionRenameDialog
          open={workspaceRenameTarget !== null}
          initialTitle={workspaceRenameTarget?.name ?? ""}
          heading={t("重命名工作区")}
          label={t("工作区名称")}
          emptyError={t("请输入工作区名称")}
          onClose={() => setWorkspaceRenameTarget(null)}
          onSubmit={submitWorkspaceRename}
        />
        {toast ? (
          <div
            role="status"
            className="app-popover fixed bottom-10 left-1/2 z-50 -translate-x-1/2 rounded-lg px-3.5 py-2 text-sm"
          >
            {toast}
          </div>
        ) : null}
        {permission ? (
          <PermissionDialog
            permission={permission}
            onAllow={answerPermission}
            onReject={rejectPermission}
          />
        ) : null}
        {elicitationEnabled && elicitation ? (
          <ElicitationDialog
            request={elicitation.request}
            onSubmit={(content) => void answerElicitation(content)}
            onDecline={() => void declineElicitation()}
            onCancel={() => void cancelElicitation()}
          />
        ) : null}
        {oauth ? (
          <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              role="dialog"
              aria-label={t("需要完成 MCP 授权")}
              ref={oauthDialogRef}
              tabIndex={-1}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  // Consume the key so the dispatcher cannot stop the turn (FR-003).
                  event.preventDefault();
                  dismissOAuth();
                }
              }}
              className="app-dialog w-[30rem] max-w-full rounded-xl p-4"
            >
              <h2 className="text-sm font-medium">
                {t("需要完成 MCP 授权")}
              </h2>
              <p className="mt-2 text-xs break-all text-muted-foreground">
                {oauth.url}
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(oauth.url)
                      .catch(() => {});
                  }}
                  className="rounded-md border border-border px-3 py-1 text-xs"
                >
                  {t("复制链接")}
                </button>
                <button
                  type="button"
                  onClick={dismissOAuth}
                  className="rounded-md bg-primary px-3 py-1 text-xs text-primary-foreground"
                >
                  {t("关闭")}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </ShortcutProvider>
  );
}
