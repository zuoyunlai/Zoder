import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import {
  ArrowRightLeft,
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
  ComposerBackend,
  ComposerMenuAction,
  MentionEntry,
} from "./components/Composer";
import { listBackends, selectBackend } from "./backendAdmin";
import {
  backendLabel,
  isAcpBackendProfile,
  isTrustedBackend,
  type BackendListView,
} from "./backendProfiles";
import { BranchChip } from "./components/BranchChip";
import { SessionBranchChip } from "./components/SessionBranchChip";
import { ExtensionChip } from "./components/ExtensionChip";
import { WorkspaceChip } from "./components/WorkspaceChip";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { BackendStatusBanner } from "./components/BackendStatusBanner";
import { WorkspaceTrustBannerGate } from "./components/WorkspaceTrustBannerGate";
import { WorkspaceTrustDialog } from "./components/WorkspaceTrustDialog";
import { AttentionCenter } from "./components/AttentionCenter";
import { DelegationDock } from "./components/DelegationDock";
import { DelegationDispatcher } from "./components/DelegationDispatcher";
import { scopedSessionKey } from "./sessionKeys";
import { HandoffPreview } from "./components/HandoffPreview";
import { TerminalBackendPanel } from "./components/TerminalBackendPanel";
import { BackendProtectionNotice } from "./components/BackendProtectionNotice";
import { ContinuationPreview } from "./components/ContinuationPreview";
import { NewProjectDialog } from "./components/NewProjectDialog";
import { ArchiveManager } from "./components/ArchiveManager";
import { PermissionDialog } from "./components/PermissionDialog";
import { ElicitationDialog } from "./components/ElicitationDialog";
import { ResizeHandle } from "./components/ResizeHandle";
import { RightDock, type RightMode } from "./components/RightDock";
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
import { REMOTE_UNAVAILABLE_TEXT, setLanguage, useT } from "./i18n";
import { mergeSlashCommands } from "./slashCommands";
import { logError } from "./log";
import { errorMessage, errorText } from "./errors";
import { scopedListDir } from "./remoteAdmin";
import {
  remoteBannerProps,
  remoteBrowseProfileId,
} from "./remoteStatus";
import {
  subscribeFeatureFlags,
  syncFeatureFlagsToBackend,
  useFeature,
} from "./features";
import { usePlatformCapabilities } from "./platform/policy";
import { closePreview, openPreview } from "./preview";
import { planUndo, restoreOverwritten, undoSnapshot } from "./snapshots";
import { sessionToHtml } from "./exportHtml";
import { searchWorkspaceSymbols } from "./symbols";
import { attentionKindsBySession } from "./state/attention";
import {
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
import type { DirEntry, DirListing } from "./workspace";
import {
  BUNDLED_BACKEND_ID,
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
import { useAppStore } from "./state/store";
import { loadOnboarding } from "./onboarding";
import {
  capabilityGuideSeen,
  firstRunSetupSeen,
  markCapabilityGuideShown,
  markFirstRunSetupShown,
} from "./onboarding";
import { BackendDiscoveryWizard } from "./components/onboarding/BackendDiscoveryWizard";
import { CapabilityGuide } from "./components/onboarding/CapabilityGuide";
import { CollaborationDialog } from "./components/CollaborationDialog";
import { FirstRunSetup } from "./components/onboarding/FirstRunSetup";
import { openExampleWorkspace } from "./examples";
import { useCapability } from "./backendCapabilities";
import { setWorkspaceTrust } from "./workspaceTrust";
import { ShortcutProvider } from "./shortcuts/ShortcutProvider";
import { toPaletteCommand, useAppCommands } from "./shortcuts/useAppCommands";
import { useShortcutBindings } from "./shortcuts/store";
import { effectiveBindings } from "./shortcuts/conflicts";
import { DEFAULT_SHORTCUT_COMMANDS } from "./shortcuts/defaults";
import { ariaBinding, labeledBindingHint } from "./shortcuts/format";
import { useBackendBootstrap } from "./app/useBackendBootstrap";
import { useWorkspaceWatcher } from "./app/useWorkspaceWatcher";
import { useUpdateChecker } from "./app/useUpdateChecker";
import { useDictation } from "./app/useDictation";
import { useDrafts } from "./app/useDrafts";
import { useFilePreview } from "./app/useFilePreview";
import {
  useAttentionNotifications,
  useBackendStatusEvents,
  useFontSizeSync,
  useLocalControlListener,
  useRemoteStatusEvents,
  useThemeSync,
  useTurnDoneNotification,
  useWindowTitle,
} from "./app/useAppEffects";
import {
  EFFORT_LABELS,
  LEFT_WIDTH_KEY,
  RIGHT_MODE_KEY,
  RIGHT_WIDTH_KEY,
  loadRightMode,
  loadWidth,
  modeOptionLabel,
  parseModes,
  parseModels,
  parseProviders,
  parseThinkingEffort,
  saveWidth,
} from "./app/appViewState";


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
  const multiBackendEnabled = useFeature("MultiBackend");
  const zoderMcpEnabled = useFeature("ZoderMcp");
  const terminalBackendEnabled = useFeature("TerminalBackend");
  const discoveryWizardOpen = useAppStore(
    (state) => state.discoveryWizardOpen,
  );
  const openDiscoveryWizard = useAppStore(
    (state) => state.openDiscoveryWizard,
  );
  const [backendList, setBackendList] = useState<BackendListView | null>(null);
  const [collaborationOpen, setCollaborationOpen] = useState(false);
  const queued = useAppStore((state) => state.queued);
  const running = useAppStore((state) => state.running);
  const sessions = useAppStore((state) => state.sessions);
  const workspace = useAppStore((state) => state.workspace);
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const remoteProfileId = useAppStore((state) => state.remoteProfileId);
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
  const currentThreadId = useAppStore((state) => state.currentThreadId);
  const fanoutBackends = useAppStore((state) => state.fanoutBackends);
  const setFanoutBackends = useAppStore((state) => state.setFanoutBackends);
  const fanoutSharedWorkspace = useAppStore((state) => state.fanoutSharedWorkspace);
  const setFanoutSharedWorkspace = useAppStore(
    (state) => state.setFanoutSharedWorkspace,
  );
  const submitFanout = useAppStore((state) => state.submitFanout);
  const crossHandoff = useAppStore((state) => state.handoff);
  const openHandoffPreview = useAppStore((state) => state.openHandoffPreview);
  const setHandoffTarget = useAppStore((state) => state.setHandoffTarget);
  const confirmHandoff = useAppStore((state) => state.confirmHandoff);
  const setContinuationTarget = useAppStore((state) => state.setContinuationTarget);
  const cancelHandoff = useAppStore((state) => state.cancelHandoff);
  const continuation = useAppStore((state) => state.continuation);
  const openContinuationPreview = useAppStore((state) => state.openContinuationPreview);
  const confirmContinuation = useAppStore((state) => state.confirmContinuation);
  const cancelContinuation = useAppStore((state) => state.cancelContinuation);
  const currentItems = useAppStore((state) => state.items);
  const usage = useAppStore((state) => state.usage);
  const usageBySession = useAppStore((state) => state.usageBySession);
  const guardrailsEnabled = useGuardrailsEnabled();
  const sessionBudgetUsd = useSessionBudgetUsd();
  const turnBudgetUsd = useTurnBudgetUsd();
  // P1 T012: per-thread backend picker options; selecting one only changes the
  // default backend (new threads), never tears down the current runtime.
  useEffect(() => {
    if (!multiBackendEnabled || !isTauri()) return;
    let cancelled = false;
    void listBackends()
      .then((list) => {
        if (!cancelled) setBackendList(list);
      })
      .catch((error) => logError("backend-list", error));
    return () => {
      cancelled = true;
    };
  }, [multiBackendEnabled, backendStatus?.activeId, backendStatus?.generation]);

  const composerBackend: ComposerBackend | undefined = useMemo(() => {
    if (!multiBackendEnabled || !backendList) return undefined;
    const options = backendList.profiles
      .filter(isAcpBackendProfile)
      .map((profile) => ({
        value: profile.id,
        label: backendLabel(profile, t),
      }));
    const value = options.some((option) => option.value === backendList.activeId)
      ? backendList.activeId
      : BUNDLED_BACKEND_ID;
    return {
      value,
      label: options.find((option) => option.value === value)?.label ?? value,
      options,
      onSelect: (next) => {
        // FR-019: the composer dropdown switches the CURRENT backend through
        // `backend_select` (the pooled-preserving path keeps every other
        // backend's runtime alive and emits `backend://changed`). Selecting
        // the active id must be a no-op: `backend_select` would restart the
        // runtime for nothing.
        if (next === value) return;
        if (
          status === "streaming" &&
          !window.confirm(t("当前正在生成回复，切换后端会中断它；确定继续吗？"))
        ) {
          return;
        }
        void selectBackend(next)
          .then((list) => setBackendList(list))
          .catch((error) => logError("backend-switch", error));
      },
    };
  }, [multiBackendEnabled, backendList, t, status]);

  const composerCollaboration = useMemo(() => {
    if (!multiBackendEnabled || !backendList) return undefined;
    const usable = backendList.profiles.filter(
      (profile) =>
        isAcpBackendProfile(profile) &&
        isTrustedBackend(profile) &&
        profile.transport.kind !== "ssh",
    );
    if (usable.length < 2) return undefined;
    return { onOpen: () => setCollaborationOpen(true) };
  }, [multiBackendEnabled, backendList]);

  const handoffTargets = useMemo(() => {
    const options = (backendList?.profiles ?? [])
      .filter(
        (profile) => isAcpBackendProfile(profile) && isTrustedBackend(profile),
      )
      .map((profile) => ({
        backendId: profile.id,
        backendName: backendLabel(profile, t),
      }));
    return options;
  }, [backendList, t]);

  const composerFanout = useMemo(() => {
    if (!multiBackendEnabled || !backendList) return undefined;
    return {
      backends: backendList.profiles
        .filter(isAcpBackendProfile)
        .map((profile) => ({
          value: profile.id,
          label: backendLabel(profile, t),
        })),
      selected: fanoutBackends,
      onChange: setFanoutBackends,
      sharedWorkspace: fanoutSharedWorkspace,
      onSharedWorkspaceChange: setFanoutSharedWorkspace,
    };
  }, [
    multiBackendEnabled,
    backendList,
    fanoutBackends,
    setFanoutBackends,
    fanoutSharedWorkspace,
    setFanoutSharedWorkspace,
    t,
  ]);

  // differentiation-visibility FR-001: show the capability discovery guide
  // once per device/version before the discovery wizard can open; never stack
  // the two modals.
  const [capabilityGuideOpen, setCapabilityGuideOpen] = useState(
    () => isTauri() && !capabilityGuideSeen(),
  );

  function closeCapabilityGuide() {
    markCapabilityGuideShown();
    setCapabilityGuideOpen(false);
  }

  function configureFromCapabilityGuide() {
    markCapabilityGuideShown();
    setCapabilityGuideOpen(false);
    setSettingsSection("features");
    setSettingsOpen(true);
  }

  // differentiation-visibility FR-006: when no model source is configured, show
  // the one-time setup guide after the capability guide closes.
  const [firstRunSetupOpen, setFirstRunSetupOpen] = useState(false);
  const [firstRunChecked, setFirstRunChecked] = useState(() => !isTauri());

  function closeFirstRunSetup() {
    markFirstRunSetupShown();
    setFirstRunSetupOpen(false);
  }

  function openExampleFromGuide() {
    markCapabilityGuideShown();
    markFirstRunSetupShown();
    setCapabilityGuideOpen(false);
    setFirstRunSetupOpen(false);
    void openExampleWorkspace().catch(() => {});
  }

  useEffect(() => {
    if (!isTauri() || capabilityGuideOpen || firstRunChecked) return;
    let cancelled = false;
    void invoke<Array<{ hasKey?: boolean }>>("list_model_providers")
      .then((providers) => {
        if (cancelled) return;
        setFirstRunChecked(true);
        const hasSource =
          Array.isArray(providers) && providers.some((item) => item.hasKey);
        if (!hasSource && !firstRunSetupSeen()) setFirstRunSetupOpen(true);
      })
      .catch(() => {
        if (!cancelled) setFirstRunChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [capabilityGuideOpen, firstRunChecked]);

  // P1 T018 / FR-009: open the discovery wizard once per device when the
  // MultiBackend capability is available.
  useEffect(() => {
    if (!multiBackendEnabled || discoveryWizardOpen) return;
    if (capabilityGuideOpen || !firstRunChecked || firstRunSetupOpen) return;
    if (!isTauri()) return;
    if (!loadOnboarding().shown) openDiscoveryWizard();
  }, [
    multiBackendEnabled,
    discoveryWizardOpen,
    openDiscoveryWizard,
    capabilityGuideOpen,
    firstRunChecked,
    firstRunSetupOpen,
  ]);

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
    () => attentionKindsBySession(attention, backendStatus?.activeId),
    [attention, backendStatus?.activeId],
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
  useEffect(() => {
    let disposed = false;
    const sync = () => {
      if (!disposed) void syncFeatureFlagsToBackend().catch(() => {});
    };
    sync();
    const unsubscribe = subscribeFeatureFlags(sync);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);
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
  const [renameTarget, setRenameTarget] = useState<SessionInfo | null>(null);
  const [workspaceRenameTarget, setWorkspaceRenameTarget] =
    useState<Project | null>(null);
  const activeBackendId = backendStatus?.activeId ?? BUNDLED_BACKEND_ID;
  const draftKey = currentId
    ? scopedSessionKey(currentId, activeBackendId)
    : null;
  const archiveBackendId =
    workspaceScope === "remote" && remoteProfileId
      ? remoteProfileId
      : activeBackendId;
  const [archivedWorkspaces, setArchivedWorkspaces] = useState<string[]>(() =>
    loadArchivedWorkspaces(archiveBackendId, workspaceScope),
  );
  useEffect(() => {
    setArchivedWorkspaces(
      loadArchivedWorkspaces(archiveBackendId, workspaceScope),
    );
  }, [archiveBackendId, workspaceScope]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const { drafts, setDrafts, attachmentsBySession, updateSessionAttachments } =
    useDrafts();
  const { dictation, toggleDictation } = useDictation(
    currentId,
    setDrafts,
    activeBackendId,
  );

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
      showToast(errorText(error));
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

  const { symbolIndexing } = useWorkspaceWatcher(workspace, symbolIndexEnabled);

  useLocalControlListener();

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
      showToast(errorText(error));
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

  useWindowTitle(currentId, currentTitle);

  const availableRelease = useUpdateChecker();

  useTurnDoneNotification(status, currentTitle);
  useAttentionNotifications(attention);
  useFontSizeSync(fontSize);
  useThemeSync();

  useBackendBootstrap();
  useBackendStatusEvents();
  useRemoteStatusEvents(remoteWorkspaceEnabled);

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

  const { fileContent, setFileContent, fileImage, fileUrl, fileMeta, fileError } =
    useFilePreview(selectedFile, workspace, fileEpoch, listDir);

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
    const deletedKey = scopedSessionKey(session.sessionId, activeBackendId);
    setDrafts((previous) => {
      if (!(deletedKey in previous)) return previous;
      const next = { ...previous };
      delete next[deletedKey];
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
          message: errorText(error),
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
          message: errorText(error),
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
            message: errorText(error),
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
          message: errorText(error),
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
          message: errorText(error),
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
      showToast(errorText(error));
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
      canonicalWorkspaceKey(path, workspaceScope) ===
      canonicalWorkspaceKey(workspace, workspaceScope)
    ) {
      showToast(t("请先切换到其他工作区再归档或删除"));
      return;
    }
    const key = canonicalWorkspaceKey(path, workspaceScope);
    const next = archivedWorkspaceKeys(archivedWorkspaces, workspaceScope).has(key)
      ? archivedWorkspaces
      : [...archivedWorkspaces, normalizeWorkspacePath(path, workspaceScope)];
    setArchivedWorkspaces(next);
    saveArchivedWorkspaces(next, archiveBackendId, workspaceScope);
    showToast(t("工作区已归档"));
  }

  function deleteWorkspace(path: string) {
    const key = canonicalWorkspaceKey(path, workspaceScope);
    const project = projects.find(
      (item) => canonicalWorkspaceKey(item.path, workspaceScope) === key,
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
        (item) => canonicalWorkspaceKey(item.path, workspaceScope) !== key,
      ),
    );
    archiveWorkspace(path);
  }

  function unarchiveWorkspace(path: string) {
    const key = canonicalWorkspaceKey(path, workspaceScope);
    const next = archivedWorkspaces.filter(
      (item) => canonicalWorkspaceKey(item, workspaceScope) !== key,
    );
    setArchivedWorkspaces(next);
    saveArchivedWorkspaces(next, archiveBackendId, workspaceScope);
    if (
      !projects.some(
        (item) => canonicalWorkspaceKey(item.path, workspaceScope) === key,
      )
    ) {
      updateProjects([
        ...projects,
        createProject(normalizeWorkspacePath(path, workspaceScope)),
      ]);
    }
  }

  const archivedSet = archivedWorkspaceKeys(archivedWorkspaces, workspaceScope);
  const visibleProjects = projects.filter(
    (project) => !archivedSet.has(canonicalWorkspaceKey(project.path, workspaceScope)),
  );
  const visibleSessions = sessions.filter(
    (session) => !archivedSet.has(canonicalWorkspaceKey(session.cwd, workspaceScope)),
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
    const hint = labeledBindingHint(label, bindings, t("未绑定"));
    return {
      title: hint,
      // Accessible names include the shortcut hint (FR-006), unlike `title` alone.
      "aria-label": hint,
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
        backendId={activeBackendId}
        canCreateProject={platform.workspaceFiles}
      />
      {isTauri() ? (
        <div className="border-t border-border p-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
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
      showToast(t(REMOTE_UNAVAILABLE_TEXT));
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
        error: errorText(error),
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

  const builtInBackend = backendStatus?.kind
    ? backendStatus.kind === "bundled"
    : activeBackendId === BUNDLED_BACKEND_ID;
  const currentMode = modeState?.availableModes?.find(
    (mode) => mode.id === modeState.currentModeId,
  );
  const composerMode = modeState?.currentModeId
    ? {
        label: modeOptionLabel(
          {
            id: modeState.currentModeId,
            name: currentMode?.name ?? modeState.currentModeId,
          },
          builtInBackend,
          t,
        ),
        options: (modeState.availableModes ?? []).map((mode) => ({
          value: mode.id,
          label: modeOptionLabel(mode, builtInBackend, t),
        })),
        onSelect: (id: string) => void setMode(id),
      }
    : undefined;

  const composerModel = modelState
    ? {
        providerLabel: providerState ? (currentProviderName ?? "") : "",
        modelLabel:
          modelState.options.find(
            (item) => item.value === modelState.current,
          )?.name ??
          modelState.current ??
          "",
        providers: providerState
          ? composerProviderOptions.map((provider) => ({
              value: provider.value,
              label: provider.name,
            }))
          : [],
        models: modelState.options.map((item) => ({
          value: item.value,
          label: item.name,
        })),
        onSelectProvider: (value: string) => {
          if (providerState) void setProvider(value);
        },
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
    if (!draftKey) return;
    setDrafts((previous) => ({
      ...previous,
      [draftKey]: `/${name} `,
    }));
  }

  function appendCommand(name: string) {
    if (!draftKey) return;
    setDrafts((previous) => {
      const existing = previous[draftKey] ?? "";
      return {
        ...previous,
        [draftKey]: existing ? `${existing}\n/${name} ` : `/${name} `,
      };
    });
  }

  const quoteMessage = useCallback(
    (text: string) => {
      if (!draftKey) return;
      setDrafts((previous) => {
        const existing = previous[draftKey] ?? "";
        const quoted = text
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
        const next = existing ? `${existing}\n${quoted}\n` : `${quoted}\n`;
        return { ...previous, [draftKey]: next };
      });
    },
    [draftKey],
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
    ...(terminalBackendEnabled
      ? [
          {
            id: "continue-terminal",
            group: "command" as const,
            icon: <ArrowRightLeft className="h-4 w-4" />,
            label: t("在终端中继续（有损）"),
            description: t("复制裁剪后的对话到终端托管后端"),
            onSelect: () => {
              if (!currentId) return;
              const terminalProfiles = (backendList?.profiles ?? []).filter(
                (profile) =>
                  profile.transport.kind === "terminal" &&
                  Boolean(profile.trustedHash),
              );
              const targets = terminalProfiles.map((profile) => ({
                backendId: profile.id,
                name: profile.name,
                kind: "terminal" as const,
                nativeResume: false,
                importable: true,
              }));
              const target =
                targets[0] ?? {
                  backendId: "",
                  name: t("终端托管"),
                  kind: "terminal" as const,
                  nativeResume: false,
                  importable: false,
                };
              openContinuationPreview({
                sourceKind: "chat",
                target,
                targets: targets.length > 0 ? targets : undefined,
                sourceId: currentId,
                sourceLabel: currentSession?.title ?? "",
                chatItems: currentItems,
              });
            },
          },
        ]
      : []),
    {
      id: "handoff",
      group: "command",
      icon: <ArrowRightLeft className="h-4 w-4" />,
      label: t("跨后端接力"),
      description: t("预览有损种子并在新线程继续"),
      onSelect: () => {
        if (!currentId) return;
        const preferred =
          handoffTargets.find(
            (target) => target.backendId !== activeBackendId,
          ) ?? handoffTargets[0];
        openHandoffPreview({
          backendId: preferred?.backendId ?? BUNDLED_BACKEND_ID,
          backendName: preferred?.backendName ?? t("goose（内置）"),
          targets: handoffTargets,
        });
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
    if (!prompt || !draftKey || readOnly) return;
    if (resolution.send) {
      void send(prompt, []);
      return;
    }
    setDrafts((previous) => {
      const existing = previous[draftKey] ?? "";
      return {
        ...previous,
        [draftKey]: existing ? `${existing}\n${prompt}` : prompt,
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
                  activeBackendId={activeBackendId}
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
                  backendId={activeBackendId}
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
              onSwitchToBundled={() =>
                void useAppStore.getState().switchToBundledBackend()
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

            <BackendProtectionNotice kind={backendStatus?.kind} />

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
                  key={`${activeBackendId}:${currentId}`}
                  notice={notice}
                  streaming={status === "streaming"}
                  readOnly={readOnly}
                  queued={queued}
                  draft={draftKey ? drafts[draftKey] ?? "" : ""}
                  attachments={
                    draftKey ? attachmentsBySession[draftKey] ?? [] : []
                  }
                  onAttachmentsChange={updateSessionAttachments}
                  chips={contextChipsEnabled ? composerChips : undefined}
                  mode={composerMode}
                  backend={composerBackend}
                  fanout={composerFanout}
                  collaboration={composerCollaboration}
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
                  onDraftChange={(text) => {
                    if (!draftKey) return;
                    setDrafts((previous) => ({
                      ...previous,
                      [draftKey]: text,
                    }));
                  }}
                  onSend={(text, attachments) => {
                    if (fanoutBackends.length > 0) {
                      const options = composerFanout?.backends ?? [];
                      const selected = fanoutBackends.map((id) => ({
                        backendId: id,
                        name:
                          options.find((option) => option.value === id)?.label ??
                          id,
                      }));
                      void submitFanout(selected, text).then((lanes) => {
                        if (lanes.length > 0) setFanoutBackends([]);
                      });
                      return;
                    }
                    void send(text, attachments);
                  }}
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
            {multiBackendEnabled && zoderMcpEnabled && currentId && currentThreadId ? (
              <DelegationDock rootThreadId={currentThreadId} />
            ) : null}
            {terminalBackendEnabled ? <TerminalBackendPanel /> : null}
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
          backendId={activeBackendId}
          indexing={symbolIndexing}
          onUndoFiles={
            isTauri() ? () => void undoLastTurnFiles() : undefined
          }
        />

        {multiBackendEnabled && zoderMcpEnabled ? <DelegationDispatcher /> : null}
        <CollaborationDialog
          open={collaborationOpen}
          onClose={() => setCollaborationOpen(false)}
        />
        <CapabilityGuide
          open={capabilityGuideOpen}
          onClose={closeCapabilityGuide}
          onConfigure={configureFromCapabilityGuide}
          onOpenExample={openExampleFromGuide}
        />
        <FirstRunSetup
          open={firstRunSetupOpen}
          onClose={closeFirstRunSetup}
          onOpenExample={openExampleFromGuide}
        />
        <BackendDiscoveryWizard />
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
        {crossHandoff ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div className="w-full max-w-lg">
              <HandoffPreview
                seed={crossHandoff.seed}
                sourceTitle={crossHandoff.sourceTitle}
                targetBackendName={crossHandoff.targetBackendName}
                targets={crossHandoff.targetOptions}
                selectedTargetId={crossHandoff.targetBackendId}
                onTargetChange={(backendId) => {
                  const option = crossHandoff.targetOptions.find(
                    (target) => target.backendId === backendId,
                  );
                  if (option) setHandoffTarget(option.backendId, option.backendName);
                }}
                onConfirm={() => void confirmHandoff()}
                onCancel={cancelHandoff}
              />
            </div>
          </div>
        ) : null}
        {continuation ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div className="w-full max-w-lg">
              <ContinuationPreview
                seed={continuation.seed}
                sourceLabel={continuation.sourceLabel}
                target={continuation.target}
                targets={continuation.targetOptions}
                onTargetChange={setContinuationTarget}
                unsupportedReason={continuation.unsupportedReason}
                onConfirm={() => void confirmContinuation()}
                onCancel={cancelContinuation}
              />
            </div>
          </div>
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
