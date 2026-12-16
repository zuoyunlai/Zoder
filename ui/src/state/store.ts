import { create } from "zustand";
import { isTauri } from "@tauri-apps/api/core";
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  InitializeResponse,
  ListSessionsResponse,
  McpServer,
  PermissionOption,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionInfo,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import type {
  AcpConnection,
  AgentMention,
  ContextReport,
  ToolListItem,
  ToolPermissionLevel,
} from "../acp/connection";
import { parseOAuthUrl } from "../mcpAuth";
import { redactText } from "../redaction";
import { connectAcp, safeRequest } from "../acp/connection";
import {
  effectiveAvailability,
  recordCapabilityProbe,
  type Availability,
  type CapabilityId,
} from "../backendCapabilities";
import {
  applyNativeSubagent,
  applyUpdate,
  interruptedMarker,
  subagentEvent,
  subagentEventFromPayload,
  transcriptText,
  type TranscriptItem,
} from "../acp/transcript";
import {
  promptContent,
  type PromptAttachment,
} from "../attachments";
import { resolveBootstrap, usableAcpUrl, type Bootstrap } from "../bootstrap";
import { forgetBranchSeed, recordBranchSeed } from "../branchSeeds";
import { loadQueued, saveQueued } from "../queued";
import { publishLocalEvent } from "../localEvents";
import {
  addAttentionItem,
  isTransientAttentionKind,
  loadAttentionItems,
  markAllAttentionRead as markAllAttentionItemsRead,
  markAttentionRead as markAttentionItemRead,
  removeAttentionForSession,
  removeAttentionItem,
  removeReadAttentionItems,
  saveAttentionItems,
  subagentAttentionItem,
  type AttentionItem,
} from "./attention";
import {
  getDefaultMode,
  getDictationProvider,
  getModelStatusLineEnabled,
  getNextQuestionEnabled,
} from "../preferences";
import { harnessStatusLine } from "../harnessStatus";
import { errorMessage } from "../errors";
import { localizeEngineNotice } from "../engineNotices";
import {
  cancelRemoteConnect as cancelRemoteDial,
  remoteConnect,
  remoteDisconnect,
} from "../remoteAdmin";
import {
  normalizeRemoteState,
  remoteErrorFrom,
  remoteProfileIdFrom,
  type RemoteConnectionState,
  type RemoteErrorInfo,
  type RemoteStatusView,
} from "../remoteStatus";
import {
  compareSkillsLock,
  loadSkillsLock,
  type SkillLockStatus,
} from "../skillsLock";
import { logError } from "../log";
import { toAcpMcpServersForBackend } from "../mcp";
import {
  loadLastModel,
  loadLastProvider,
  saveLastModel,
  saveLastProvider,
} from "../providers";
import {
  BUNDLED_BACKEND_ID,
  forgetLastSession,
  loadLastSession,
  loadWorkspace,
  normalizeWorkspacePath,
  saveLastSession,
  saveWorkspace,
} from "../workspace";
import {
  getWorkspaceTrust,
  setWorkspaceTrust,
  type WorkspaceTrust,
} from "../workspaceTrust";
import type {
  CreateScheduleInput,
  RunScheduleResult,
  ScheduledJob,
} from "../schedules";
import type { RecipeDefinition, RecipeEntry } from "../recipes";
import type { ExtensionList, GooseExtension } from "../extensions";
import {
  filterUserInvocableCommands,
  type SkillEntry,
  type SkillInput,
} from "../skills";
import { createSkillUsageTracker } from "../skillUsageStore";
import type { GooseApp } from "../apps";
import type { SlashCommand } from "../slashCommands";
import {
  addSessionUsage,
  emptyUsageTotals,
  resetTurn,
  type SessionUsage,
  type WireUsage,
} from "../usage";
import {
  checkpointTurn,
  finishTurn,
  markSnapshotRaced,
  warmSnapshots,
} from "../snapshots";
import {
  transcriptArchiveContent,
  writeTranscriptArchive,
} from "../transcripts";
import {
  saveSnapshot,
  takeSnapshot,
  type SessionSnapshot,
} from "./sessionSnapshots";

export type ConnectionStatus = "connecting" | "ready" | "streaming" | "error";

/**
 * Runtime view of the desktop backend, mirroring Rust's `BackendStatusView`.
 * `generation` changes whenever the runtime is replaced, so a new `ready`
 * generation means the UI must clear and re-init (FR-009).
 */
export interface BackendStatus {
  generation: number;
  activeId: string;
  kind: string; // "bundled" | "stdio" | "websocket" | "ssh"
  state: "starting" | "ready" | "error";
  reason?: string;
}

export interface Usage {
  used: number;
  size: number;
}

export interface TerminalTab {
  id: string;
  title: string;
  workspace: string;
}

export interface SideChatState {
  sessionId: string;
  items: TranscriptItem[];
  status: "starting" | "ready" | "streaming" | "error";
  error: string | null;
  permission: {
    title: string;
    options: PermissionOption[];
    kind?: string;
    details?: string;
    description?: string;
  } | null;
}

export interface AppState {
  status: ConnectionStatus;
  backendStatus: BackendStatus | null;
  /**
   * InitializeResponse of the last successful handshake (FR-006): may still
   * describe the previous runtime while a switch is failing or erroring. Null
   * before the first successful handshake.
   */
  backendInfo: InitializeResponse | null;
  readOnly: boolean;
  sessions: SessionInfo[];
  workspace: string;
  workspaceScope: "local" | "remote";
  /**
   * Remote workspace connection, mirrored from `RemoteStatusView` (FR-002).
   * Runtime state only: the ssh child dies with the process, so a restart is
   * always `idle` and nothing here joins a persisted schema.
   */
  remoteState: RemoteConnectionState;
  remoteProfileId: string | null;
  remoteError: RemoteErrorInfo | null;
  workspaceTrust: WorkspaceTrust | "unknown";
  workspaceTrustLoaded: boolean;
  workspaceTrustPrompt: { path: string } | null;
  workspaceTrustError: string | null;
  currentId: string | null;
  items: TranscriptItem[];
  usage: Usage | null;
  usageBySession: Record<string, SessionUsage>;
  contextReport: ContextReport | null;
  queued: number;
  running: string[];
  attention: AttentionItem[];
  modes: unknown;
  configOptions: unknown;
  error: string | null;
  notice: string | null;
  suggestion: string | null;
  permission: {
    title: string;
    options: PermissionOption[];
    kind?: string;
    details?: string;
    description?: string;
  } | null;
  sideChat: SideChatState | null;
  terminalTabs: TerminalTab[];
  activeTerminalId: string | null;
  init(): Promise<void>;
  resetBackend(): Promise<void>;
  applyBackendStatus(status: BackendStatus): void;
  retryBackend(): Promise<void>;
  restoreBundledBackend(): Promise<void>;
  /** Mirrors one `remote://changed` payload (FR-002) and follows it with the scope. */
  applyRemoteStatus(view: RemoteStatusView): void;
  /** Connects a profile and enters its remote scope; resolves success. */
  connectRemote(profileId: string): Promise<boolean>;
  /** Stops the ssh child first, then hands the scope back to local (FR-011). */
  disconnectRemote(): Promise<void>;
  /**
   * Raises the user's cancel for the dial in flight (T017c, FR-002 / AC-002) by
   * reusing the probe's shared cancel slot. State changes only when Rust says so:
   * this never optimistically claims the dial stopped (AC-002).
   */
  cancelRemoteConnect(): Promise<void>;
  newSession(recipeId?: string): Promise<void>;
  openSession(id: string): Promise<void>;
  openSideChat(): Promise<void>;
  closeSideChat(): Promise<void>;
  sendSideMessage(text: string): Promise<void>;
  cancelSideChat(): Promise<void>;
  addTerminalTab(tab: TerminalTab): void;
  removeTerminalTab(id: string): void;
  setActiveTerminalId(id: string | null): void;
  clearTerminalTabs(): void;
  clearSuggestion(): void;
  answerSidePermission(optionId: string): void;
  rejectSidePermission(): void;
  loadSessionItems(id: string): Promise<TranscriptItem[]>;
  renameSession(id: string, title: string): Promise<void>;
  forkFromMessage(itemId: string): Promise<void>;
  moveSession(id: string, workingDir: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  archiveSession(id: string): Promise<void>;
  unarchiveSession(id: string): Promise<void>;
  exportSession(id: string, format: "markdown" | "json"): Promise<string>;
  searchSessions(query: string): Promise<SessionInfo[]>;
  listSchedules(): Promise<ScheduledJob[]>;
  createSchedule(input: CreateScheduleInput): Promise<void>;
  updateSchedule(id: string, cron: string): Promise<void>;
  deleteSchedule(id: string): Promise<void>;
  pauseSchedule(id: string): Promise<void>;
  unpauseSchedule(id: string): Promise<void>;
  runScheduleNow(id: string): Promise<RunScheduleResult>;
  listScheduleSessions(id: string, limit?: number): Promise<SessionInfo[]>;
  listRecipes(): Promise<RecipeEntry[]>;
  saveRecipe(recipe: RecipeDefinition, id?: string): Promise<string>;
  decodeRecipe(deeplink: string): Promise<RecipeDefinition>;
  encodeRecipe(recipe: RecipeDefinition): Promise<string>;
  recipeToYaml(recipe: RecipeDefinition): Promise<string>;
  parseRecipe(content: string): Promise<RecipeDefinition>;
  deleteRecipe(id: string): Promise<void>;
  listExtensions(): Promise<ExtensionList>;
  setExtensionEnabled(configKey: string, enabled: boolean): Promise<void>;
  addExtension(extension: GooseExtension, enabled: boolean): Promise<void>;
  removeExtension(configKey: string): Promise<void>;
  listSkills(): Promise<SkillEntry[]>;
  listSkillLayers(): Promise<SkillEntry[]>;
  createSkill(input: SkillInput): Promise<void>;
  updateSkill(
    entry: SkillEntry,
    input: Omit<SkillInput, "global">,
  ): Promise<void>;
  deleteSkill(entry: SkillEntry): Promise<void>;
  exportSkill(entry: SkillEntry): Promise<{ json: string; filename: string }>;
  importSkill(data: string, global: boolean): Promise<SkillEntry[]>;
  listApps(): Promise<GooseApp[]>;
  importApp(html: string): Promise<string>;
  exportApp(name: string): Promise<string>;
  deleteApp(name: string): Promise<void>;
  listSlashCommands(): Promise<SlashCommand[]>;
  listTools(sessionId: string): Promise<ToolListItem[]>;
  listAgentMentions(options: {
    cwd?: string;
    sessionId?: string;
  }): Promise<AgentMention[]>;
  loadContextReport(sessionId?: string): Promise<void>;
  setToolPermissions(
    entries: Array<{ toolName: string; permission: ToolPermissionLevel }>,
  ): Promise<void>;
  setWorkspace(path: string): Promise<void>;
  enterScope(scope: "local" | "remote", cwd: string): Promise<void>;
  answerWorkspaceTrust(
    decision: "trusted" | "untrusted" | "cancelled",
  ): Promise<void>;
  refreshWorkspaceTrust(path?: string): Promise<void>;
  send(text: string, attachments?: PromptAttachment[]): Promise<void>;
  steer(text: string, attachments?: PromptAttachment[]): Promise<void>;
  regenerate(): Promise<void>;
  cancel(): Promise<void>;
  answerPermission(optionId: string): void;
  answerPermissionForSession(sessionId: string, optionId: string): boolean;
  patchActiveSession(sessionId: string, patch: ActiveSessionPatch): void;
  dictationAvailability(): Promise<{ ready: boolean; message: string }>;
  transcribeAudio(audio: string, mimeType: string): Promise<string>;
  checkSkillsLock(): Promise<SkillLockStatus[]>;
  getDiagnostics(level: "summary" | "full"): Promise<unknown>;
  rejectPermission(): void;
  elicitation: {
    sessionId: string;
    request: CreateElicitationRequest;
  } | null;
  answerElicitation(content: Record<string, unknown>): Promise<void>;
  declineElicitation(): Promise<void>;
  cancelElicitation(): Promise<void>;
  oauth: { url: string } | null;
  dismissOAuth(): void;
  markAttentionRead(id: string): void;
  markAllAttentionRead(): void;
  clearReadAttention(): void;
  dismissAttention(id: string): void;
  activateAttention(id: string): Promise<void>;
  setProvider(providerId: string): Promise<void>;
  setMode(modeId: string): Promise<void>;
  setModel(modelId: string): Promise<void>;
  setThinkingEffort(value: string): Promise<void>;
}

/** Transcript view keys a session patch may touch. */
export type ActiveSessionViewPatch = Partial<
  Pick<
    AppState,
    "items" | "status" | "notice" | "suggestion" | "permission" | "error"
  >
>;

type ActiveSessionPatch =
  | ActiveSessionViewPatch
  | ((state: AppState) => ActiveSessionViewPatch);

type SetState = (
  partial: Partial<AppState> | ((state: AppState) => Partial<AppState>),
) => void;
type GetState = () => AppState;

function uniqueId(prefix: string): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return `${prefix}-${cryptoApi.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatDetails(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const text = JSON.stringify(value, null, 2);
    return text.length > 2000
      ? `${redactText(text.slice(0, 2000))}…`
      : redactText(text);
  } catch {
    return redactText(String(value).slice(0, 2000));
  }
}

function textFromToolCallContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const entry = block as { type?: unknown; content?: unknown };
      if (entry.type !== "content") return "";
      if (!entry.content || typeof entry.content !== "object") return "";
      const inner = entry.content as { type?: unknown; text?: unknown };
      return inner.type === "text" && typeof inner.text === "string"
        ? inner.text
        : "";
    })
    .join("\n")
    .trim();
  return text || undefined;
}

function configOptionsFrom(response: unknown): unknown | null {
  if (
    response &&
    typeof response === "object" &&
    Array.isArray((response as { configOptions?: unknown }).configOptions)
  ) {
    return (response as { configOptions: unknown }).configOptions;
  }
  return null;
}

function withConfigValue(
  configOptions: unknown,
  configId: string,
  value: string,
): unknown {
  if (!Array.isArray(configOptions)) return configOptions;
  return configOptions.map((option) =>
    typeof option === "object" &&
    option !== null &&
    (option as { id?: string }).id === configId
      ? { ...option, currentValue: value }
      : option,
  );
}

interface ConfigOptionView {
  currentValue?: string;
  options?: Array<{ value: string }>;
}

function findConfigOption(
  configOptions: unknown,
  configId: string,
): ConfigOptionView | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  return configOptions.find(
    (option) =>
      typeof option === "object" &&
      option !== null &&
      (option as { id?: string }).id === configId,
  ) as ConfigOptionView | undefined;
}

function configValue(
  configOptions: unknown,
  configId: string,
): string | undefined {
  return findConfigOption(configOptions, configId)?.currentValue;
}

function modelAvailable(configOptions: unknown, modelId: string): boolean {
  return (
    findConfigOption(configOptions, "model")?.options?.some(
      (option) => option.value === modelId,
    ) ?? false
  );
}

const READ_ONLY_TOOL_KINDS = new Set(["read", "search", "fetch", "think"]);
const SIDE_CHAT_ITEM_UPDATES = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
]);
/**
 * Updates a captured replay leaves to normal handling: they carry live run
 * and context state rather than transcript items.
 */
const OPEN_REPLAY_LIVE_UPDATES = new Set([
  "session_info_update",
  "usage_update",
  "config_option_update",
]);

function toolMayWrite(kind: unknown): boolean {
  return typeof kind !== "string" || !READ_ONLY_TOOL_KINDS.has(kind);
}

type WorkspaceTrustDecision = WorkspaceTrust | "cancelled";

let trustResolver: ((decision: WorkspaceTrustDecision) => void) | null = null;

function createState(
  set: SetState,
  get: GetState,
  connectionFactory: () => Promise<AcpConnection>,
  bootstrapProvider: () => Promise<Bootstrap>,
): AppState {
  let connection: AcpConnection | null = null;
  let bootstrap: Bootstrap | null = null;
  let connecting: Promise<AcpConnection> | null = null;
  let closedSignal: Promise<never> | null = null;
  let pendingPermissions: Array<{
    attentionId: string;
    sessionId: string;
    request: RequestPermissionRequest;
    resolve: (response: RequestPermissionResponse) => void;
  }> = [];
  const pendingElicitations: Array<{
    attentionId: string;
    sessionId: string;
    request: CreateElicitationRequest;
    resolve: (response: CreateElicitationResponse) => void;
  }> = [];
  let attentionItems: AttentionItem[] = loadAttentionItems();
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let backendRestartAttempted = false;
  let actionEpoch = 0;
  // Bumped by resetBackend: attempts started before a backend switch must not
  // publish their connection, bootstrap, sessions or status afterwards.
  let connectEpoch = 0;
  let reconnectInterrupted = false;
  const discardedConnections = new WeakSet<AcpConnection>();
  let initRetryActive = false;
  // Last backend runtime the UI has seen, as `activeId:kind:generation`. A
  // different value on a non-error status means the runtime was replaced and
  // the cached UI state belongs to the old one (FR-009).
  let runtimeKey: string | null = null;
  // The `{scope, workspace}` pair the app was on before a remote session claimed
  // it. It stays in memory because `saveWorkspace` is keyed by backend id alone:
  // without a copy, returning from a remote session would have nothing to restore
  // and the remote directory would remain as the local record (FR-011, AC-011).
  // The *scope* is captured alongside the path because the pre-dial scope is not
  // always "local" — `bootstrap()` derives `workspace_scope` from the active backend's
  // kind, so an SSH backend rests in "remote" on its own — and handing that back as
  // "local" would unlock the write panels against a backend still serving a remote
  // directory.
  let scopeBeforeRemote: { scope: "local" | "remote"; workspace: string } | null = null;
  // The path `remote_connect` handed back for the current session. Non-null is the
  // only signal that a *feature* session is live, as opposed to the scope an SSH
  // backend derives for itself.
  let remoteWorkspacePath: string | null = null;
  // Marks the dial in flight as one the user asked to cancel, so `connectRemote`'s
  // catch can tell a cancel from a failure (T017c, AC-002). A marker rather than a
  // read of the rejection because `remote_connect` settles twice over, in no
  // guaranteed order: Rust both emits `remote://changed` on idle and returns
  // `Err(SPAWN_CANCELLED)`, and this side reacts to whichever lands first. The
  // alternative is matching Rust's `"backend start cancelled"` literal, which no test
  // can watch drift. Reset at the start of every dial and consumed by that dial's
  // catch; a dial the cancel lost the race against and which then *succeeded* leaves
  // it standing — nothing clears it on the success path. That is harmless only because
  // the next dial resets before anything reads it, not because the marker expires.
  let dialCancelRequested = false;
  const activeRunBySession = new Map<string, string>();
  const hiddenSessionIds = new Set<string>();
  const SIDE_CHAT_KEY = "zoder.sideChat.session";
  let sideChatEpoch = 0;

  function storedSideSession(): string | null {
    try {
      return window.localStorage.getItem(SIDE_CHAT_KEY);
    } catch {
      return null;
    }
  }

  function rememberSideSession(id: string | null) {
    try {
      if (id) window.localStorage.setItem(SIDE_CHAT_KEY, id);
      else window.localStorage.removeItem(SIDE_CHAT_KEY);
    } catch {
      // Storage may be unavailable; the session is still deleted on close.
    }
  }

  const staleSideSession = storedSideSession();
  if (staleSideSession) hiddenSessionIds.add(staleSideSession);
  const pendingSteerMessages = new Set<string>();
  const queuedBySession = loadQueued();
  const sessionSnapshots = new Map<string, SessionSnapshot>();
  /**
   * Replays captured while `openSession` reloads a session whose view was
   * restored from a snapshot: the restored items and the replayed history
   * describe the same turns, so only the replay is kept once it lands.
   */
  const openReplayCaptures = new Map<string, TranscriptItem[]>();

  /** Keeps the view being left so switching back can restore it at once. */
  function saveLeavingSnapshot(targetId: string) {
    const state = get();
    const leaving = state.currentId;
    if (!leaving || leaving === targetId) return;
    saveSnapshot(sessionSnapshots, leaving, {
      items: state.items,
      status: state.status,
      usage: state.usage,
      notice: state.notice,
      suggestion: state.suggestion,
      permission: state.permission,
    });
  }

  function requestWorkspaceTrust(
    path: string,
  ): Promise<WorkspaceTrustDecision> {
    const previous = trustResolver;
    trustResolver = null;
    previous?.("cancelled");
    return new Promise<WorkspaceTrustDecision>((resolve) => {
      trustResolver = resolve;
      set({ workspaceTrustPrompt: { path }, workspaceTrustError: null });
    });
  }

  function syncQueued() {
    const id = get().currentId;
    set({ queued: id ? (queuedBySession.get(id)?.length ?? 0) : 0 });
    saveQueued(queuedBySession);
  }
  const idleWaiters = new Map<string, Set<() => void>>();
  const loadingSessions = new Map<string, Promise<void>>();
  const replayCaptures = new Map<string, TranscriptItem[]>();
  const resumedLoads = new Set<string>();
  const runningSessions = new Set<string>();
  const failedSessions = new Set<string>();
  const pendingCheckpoints = new Set<string>();
  const pendingCheckpointPromises = new Map<string, Promise<string | null>>();
  const racedCheckpoints = new Set<string>();
  const lastActivityBySession = new Map<string, number>();
  const PROMPT_INACTIVITY_MS = 10 * 60 * 1000;
  const PROMPT_WATCHDOG_INTERVAL_MS = 30 * 1000;

  async function promptWithWatchdog(
    conn: AcpConnection,
    sessionId: string,
    content: Parameters<AcpConnection["prompt"]>[1],
  ) {
    let rejectInactivity!: (error: Error) => void;
    const inactivity = new Promise<never>((_, reject) => {
      rejectInactivity = reject;
    });
    const startedAt = Date.now();
    lastActivityBySession.set(sessionId, startedAt);
    const watchdog = setInterval(() => {
      const last = lastActivityBySession.get(sessionId) ?? startedAt;
      if (Date.now() - last < PROMPT_INACTIVITY_MS) return;
      clearInterval(watchdog);
      void conn
        .cancel(sessionId)
        .catch((error) => logError("cancel-after-inactivity", error));
      rejectInactivity(
        new Error("后端超过 10 分钟没有响应，已请求停止"),
      );
    }, PROMPT_WATCHDOG_INTERVAL_MS);
    try {
      return await Promise.race([
        conn.prompt(sessionId, content),
        closedSignal ?? Promise.resolve(),
        inactivity,
      ]);
    } finally {
      clearInterval(watchdog);
    }
  }

  function syncRunning() {
    const running = [...runningSessions].sort();
    if (
      running.length !== get().running.length ||
      running.some((id, index) => id !== get().running[index])
    ) {
      set({ running });
    }
  }

  // Writes transcript view state only while `sessionId` is the active
  // session; writes for any other session are dropped. Accepts `null` so the
  // prompt error path can funnel its no-session case through the same guard.
  function patchActiveSession(
    sessionId: string | null,
    patch: ActiveSessionPatch,
  ): void {
    if (get().currentId !== sessionId) return;
    set(patch);
  }

  function isIdleSession(sessionId: string): boolean {
    if (activeRunBySession.get(sessionId)) return false;
    if (get().currentId === sessionId && get().status === "streaming") {
      return false;
    }
    return true;
  }

  function notifyIdle(sessionId: string) {
    if (!isIdleSession(sessionId)) return;
    const waiters = idleWaiters.get(sessionId);
    if (!waiters) return;
    idleWaiters.delete(sessionId);
    for (const resolve of waiters) resolve();
  }

  function awaitIdle(sessionId: string, timeoutMs = 10000): Promise<boolean> {
    if (isIdleSession(sessionId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiters = idleWaiters.get(sessionId) ?? new Set<() => void>();
      idleWaiters.set(sessionId, waiters);
      let timer: ReturnType<typeof setTimeout>;
      const onIdle = () => {
        clearTimeout(timer);
        waiters.delete(onIdle);
        if (waiters.size === 0) idleWaiters.delete(sessionId);
        resolve(true);
      };
      waiters.add(onIdle);
      timer = setTimeout(() => {
        waiters.delete(onIdle);
        if (waiters.size === 0) idleWaiters.delete(sessionId);
        resolve(false);
      }, timeoutMs);
    });
  }

  async function quiesceSession(sessionId: string) {
    queuedBySession.delete(sessionId);
    if (get().currentId === sessionId) {
      syncQueued();
    } else {
      saveQueued(queuedBySession);
    }
    const running =
      activeRunBySession.get(sessionId) ||
      (get().currentId === sessionId && get().status === "streaming");
    if (!running) return;
    if (get().currentId === sessionId) {
      await get().cancel();
    } else if (connection) {
      try {
        await connection.cancel(sessionId);
      } catch {
        // The run may already have ended; waiting below is still safe.
      }
      activeRunBySession.delete(sessionId);
      runningSessions.delete(sessionId);
      syncRunning();
      notifyIdle(sessionId);
    }
    await awaitIdle(sessionId, 5000);
  }

  function enqueueMessage(
    sessionId: string,
    text: string,
    attachments: PromptAttachment[],
  ) {
    const pending = queuedBySession.get(sessionId) ?? [];
    pending.push({ text, attachments });
    queuedBySession.set(sessionId, pending);
    syncQueued();
    set({ notice: "已加入队列，本轮结束后发送" });
  }

  function takeQueued(sessionId: string) {
    const pending = queuedBySession.get(sessionId);
    const next = pending?.shift();
    if (pending && pending.length === 0) {
      queuedBySession.delete(sessionId);
    }
    syncQueued();
    return next ?? null;
  }

  async function drainQueue(sessionId: string) {
    if (get().currentId !== sessionId) return;
    if (get().status === "streaming") return;
    if (activeRunBySession.get(sessionId)) return;
    const next = takeQueued(sessionId);
    if (next) await promptNow(next.text, next.attachments);
  }

  function stopNotice(response: unknown): string | null {
    const reason = (response as { stopReason?: string } | undefined)?.stopReason;
    if (reason === "max_tokens") return "已达到输出上限，回复可能不完整";
    if (reason === "cancelled") return "已停止生成";
    return null;
  }

  function suggestionContext(items: TranscriptItem[]): string {
    const parts: string[] = [];
    for (const item of items.slice(-8)) {
      const text = transcriptText(item).trim();
      if (!text) continue;
      const label =
        item.kind === "user"
          ? "User"
          : item.kind === "assistant"
            ? "Assistant"
            : "Other";
      parts.push(`${label}: ${text.slice(0, 600)}`);
    }
    return parts.join("\n\n").slice(-3000);
  }

  async function maybeSuggestQuestion(sessionId: string) {
    if (!getNextQuestionEnabled() || get().readOnly) return;
    if (get().currentId !== sessionId || get().status !== "ready") return;
    if ((queuedBySession.get(sessionId)?.length ?? 0) > 0) return;
    const context = suggestionContext(get().items);
    if (!context) return;
    let conn: AcpConnection;
    try {
      conn = await ensureConnection();
    } catch {
      return;
    }
    if (!conn.suggestQuestion) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const suggestion = await Promise.race([
        gooseOptional<string | null>("suggest", null, () =>
          conn.suggestQuestion!(sessionId, context),
        ),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 15_000);
        }),
      ]);
      if (!suggestion) return;
      if (get().currentId !== sessionId || get().status !== "ready") return;
      if ((queuedBySession.get(sessionId)?.length ?? 0) > 0) return;
      set({ suggestion });
    } catch {
      // Suggestions are best effort; failures stay silent.
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  const RECONNECT_DELAYS_MS = [1000, 3000, 6000, 12000, 20000];

  function cancelReconnect() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempt = 0;
    backendRestartAttempted = false;
    actionEpoch += 1;
    reconnectInterrupted = false;
  }

  async function tryRestartBackend(): Promise<boolean> {
    try {
      const core = await import("@tauri-apps/api/core");
      if (!core.isTauri()) return false;
      await core.invoke("restart_backend");
      return true;
    } catch {
      return false;
    }
  }

  function externalBackendKind(kind?: string): boolean {
    return kind === "stdio" || kind === "websocket" || kind === "ssh";
  }

  /**
   * The last scope that was actually read. A failed `bootstrapProvider()` call
   * must not make an external backend look bundled, so the reconnect path reuses
   * this instead of falling back to "unknown" (FR-015).
   */
  let lastReconnectScope: { kind?: string; generation?: number } | null = null;

  /**
   * Records a successful bootstrap read for the reconnect path. Every reader
   * feeds it, so one failing read never discards what another one just learned.
   */
  function rememberBackendScope(resolved: Bootstrap) {
    lastReconnectScope = {
      kind: resolved.backendKind,
      generation: resolved.generation,
    };
  }

  /**
   * The backend a reconnect attempt is talking to. `undefined` fields mean the
   * source cannot tell (web pairing, legacy payloads, a failed read before any
   * successful one) and every kind/generation check below then behaves exactly
   * as before.
   */
  async function reconnectScope(): Promise<{
    kind?: string;
    generation?: number;
  }> {
    try {
      const boot = await bootstrapProvider();
      rememberBackendScope(boot);
      return { kind: boot.backendKind, generation: boot.generation };
    } catch {
      // Fail closed: keep the last known scope, so a read failure can never turn
      // an external backend into a bundled one and restart it behind the user.
      return lastReconnectScope ?? {};
    }
  }

  function cwdForSession(id: string): string {
    const info = get().sessions.find((session) => session.sessionId === id);
    return info?.cwd || get().workspace;
  }

  function scheduleReconnect() {
    if (reconnectTimer !== null) return;
    if (reconnectAttempt >= RECONNECT_DELAYS_MS.length) {
      set({ status: "error", error: "连接已断开，请重连" });
      return;
    }
    const delay =
      RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    set({ status: "connecting", error: null });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      const epoch = actionEpoch;
      const sessionEpoch = connectEpoch;
      void (async () => {
        // Captured before dialing: the failure path must know whether the
        // backend this attempt targets is the bundled one.
        const attemptScope = await reconnectScope();
        let conn: AcpConnection;
        let info: InitializeResponse;
        try {
          conn = await ensureConnection();
          info = await conn.initialize();
        } catch {
          if (epoch !== actionEpoch) return;
          // Only connection-level failures restart the shared backend. A
          // failing session reload below must not, or a deleted workspace or
          // stale session would kill and respawn the sidecar forever.
          reconnectAttempt += 1;
          // An external backend is never restarted behind the user's back
          // (FR-015): it keeps redialing its own upstream and surfaces `error`
          // once the delays are exhausted.
          if (
            !backendRestartAttempted &&
            !externalBackendKind(attemptScope.kind)
          ) {
            backendRestartAttempted = true;
            await tryRestartBackend();
          }
          scheduleReconnect();
          return;
        }

        // A send or session switch happened while connecting; it owns the
        // connection now, so do not reload over it or reset its status.
        if (epoch !== actionEpoch) return;

        // TECH.md:107: a reconnect that landed after the backend was replaced
        // belongs to the old one. Additive to the epoch guards above; without a
        // generation on either side the check is a no-op.
        const currentScope = await reconnectScope();
        if (
          typeof attemptScope.generation === "number" &&
          typeof currentScope.generation === "number" &&
          attemptScope.generation !== currentScope.generation
        ) {
          return;
        }

        reconnectAttempt = 0;
        backendRestartAttempted = false;
        set({ status: "ready", error: null, backendInfo: info });

        await loadSessions(conn, sessionEpoch);
        if (epoch !== actionEpoch) return;
        const currentId = get().currentId;
        if (!currentId) return;
        if (!loadingSessions.has(currentId)) {
          try {
            set({ items: [] });
            await conn.loadSession(
              currentId,
              cwdForSession(currentId),
              resolveMcpServers(),
            );
          } catch (error) {
            set({ error: errorMessage(error) });
          }
          if (get().currentId === currentId && get().status !== "streaming") {
            const marker = interruptedMarker(get().items);
            if (marker) {
              set((state) => ({ items: [...state.items, marker] }));
            }
          }
        }
        if (reconnectInterrupted) {
          reconnectInterrupted = false;
          set({ notice: "上一轮回复因连接中断而停止" });
        }
        if (get().currentId === currentId) {
          setTimeout(() => {
            void drainQueue(currentId);
          }, 0);
        }
      })();
    }, delay);
  }

  function syncPermissionState() {
    const sessionId = get().currentId;
    const first = sessionId
      ? pendingPermissions.find((pending) => pending.sessionId === sessionId)
      : undefined;
    set({
      permission: first
        ? {
            title: first.request.toolCall?.title ?? "",
            options: first.request.options,
            kind: first.request.toolCall?.kind ?? undefined,
            details: formatDetails(first.request.toolCall?.rawInput),
            description: textFromToolCallContent(
              first.request.toolCall?.content,
            ),
          }
        : null,
    });
    syncElicitation();
  }

  function syncSidePermissionState() {
    const side = get().sideChat;
    if (!side) return;
    const first = pendingPermissions.find(
      (pending) => pending.sessionId === side.sessionId,
    );
    set((state) =>
      state.sideChat && state.sideChat.sessionId === side.sessionId
        ? {
            sideChat: {
              ...state.sideChat,
              permission: first
                ? {
                    title: first.request.toolCall?.title ?? "",
                    options: first.request.options,
                    kind: first.request.toolCall?.kind ?? undefined,
                    details: formatDetails(first.request.toolCall?.rawInput),
                    description: textFromToolCallContent(
                      first.request.toolCall?.content,
                    ),
                  }
                : null,
            },
          }
        : {},
    );
  }

  async function cleanupStaleSideSession(conn: AcpConnection) {
    if (get().sideChat) return;
    const stale = storedSideSession();
    if (!stale) return;
    hiddenSessionIds.add(stale);
    if (!conn.deleteSession) return;
    try {
      await conn.deleteSession(stale);
      hiddenSessionIds.delete(stale);
      rememberSideSession(null);
    } catch {
      // Keep it hidden; the cleanup is retried on the next launch.
    }
  }

  function syncElicitation() {
    const sessionId = get().currentId;
    const active = sessionId
      ? pendingElicitations.find((item) => item.sessionId === sessionId)
      : undefined;
    set({
      elicitation: active
        ? { sessionId: active.sessionId, request: active.request }
        : null,
    });
  }

  function cancelPendingElicitations(sessionId?: string) {
    const kept: typeof pendingElicitations = [];
    for (const pending of pendingElicitations.splice(0)) {
      if (sessionId && pending.sessionId !== sessionId) {
        kept.push(pending);
        continue;
      }
      pending.resolve({ action: "cancel" });
      if (pending.attentionId) {
        attentionItems = removeAttentionItem(
          attentionItems,
          pending.attentionId,
        );
      }
    }
    pendingElicitations.push(...kept);
    publishAttention();
    syncElicitation();
  }

  function resolveElicitation(
    action: "accept" | "decline" | "cancel",
    content?: Record<string, unknown>,
  ) {
    const shown = get().elicitation;
    if (!shown) return;
    const index = pendingElicitations.findIndex(
      (item) => item.request === shown.request,
    );
    if (index < 0) return;
    const [pending] = pendingElicitations.splice(index, 1);
    pending.resolve(
      action === "accept"
        ? ({ action: "accept", content } as CreateElicitationResponse)
        : ({ action } as CreateElicitationResponse),
    );
    if (pending.attentionId) {
      attentionItems = removeAttentionItem(
        attentionItems,
        pending.attentionId,
      );
      publishAttention();
    }
    syncElicitation();
  }

  function publishAttention() {
    saveAttentionItems(attentionItems);
    set({ attention: attentionItems });
  }

  function addAttention(item: AttentionItem) {
    attentionItems = addAttentionItem(attentionItems, item);
    publishAttention();
  }

  function markSessionAttentionRead(sessionId: string) {
    let changed = false;
    attentionItems = attentionItems.map((item) => {
      if (
        item.sessionId === sessionId &&
        !isTransientAttentionKind(item.kind) &&
        !item.read
      ) {
        changed = true;
        return { ...item, read: true };
      }
      return item;
    });
    if (changed) publishAttention();
  }

  function sessionLabel(sessionId: string): string {
    const session = get().sessions.find((item) => item.sessionId === sessionId);
    const title = session?.title?.trim();
    return title || sessionId;
  }

  function resolvePermissionsForSession(
    sessionId: string,
    response: RequestPermissionResponse,
  ) {
    const hasPending = pendingPermissions.some(
      (pending) => pending.sessionId === sessionId,
    );
    const hasAttention = attentionItems.some(
      (item) => item.sessionId === sessionId && item.kind === "permission",
    );
    if (!hasPending && !hasAttention) return;

    const remaining: typeof pendingPermissions = [];
    for (const pending of pendingPermissions) {
      if (pending.sessionId === sessionId) {
        pending.resolve(response);
      } else {
        remaining.push(pending);
      }
    }
    pendingPermissions = remaining;
    attentionItems = removeAttentionForSession(
      attentionItems,
      sessionId,
      "permission",
    );
    publishAttention();
    syncPermissionState();
    syncSidePermissionState();
  }

  function resolveAllPermissions(response: RequestPermissionResponse) {
    for (const pending of pendingPermissions) {
      pending.resolve(response);
    }
    pendingPermissions = [];
    attentionItems = attentionItems.filter(
      (item) => item.kind !== "permission",
    );
    publishAttention();
    syncPermissionState();
  }

  function takeCurrentPermission() {
    const sessionId = get().currentId;
    if (!sessionId) return undefined;
    const index = pendingPermissions.findIndex(
      (pending) => pending.sessionId === sessionId,
    );
    if (index < 0) return undefined;
    const [pending] = pendingPermissions.splice(index, 1);
    attentionItems = removeAttentionItem(attentionItems, pending.attentionId);
    publishAttention();
    return pending;
  }

  function backendScope(): string {
    return bootstrap?.backendId || BUNDLED_BACKEND_ID;
  }

  /**
   * MCP entries for `session/new`/`session/load`. `bootstrap` is authoritative
   * once connected, so the current scope decides it; only the bundled backend
   * inherits the local set (FR-017/AC-018).
   */
  function resolveMcpServers(backendId: string = backendScope()): McpServer[] {
    return toAcpMcpServersForBackend(backendId);
  }

  async function ensureConnection(): Promise<AcpConnection> {
    if (connection) return connection;
    if (!connecting) {
      const epoch = connectEpoch;
      connecting = (async () => {
        const resolved = await bootstrapProvider();
        if (epoch !== connectEpoch) throw new Error("后端已切换，连接已取消");
        bootstrap = resolved;
        rememberBackendScope(resolved);
        if (resolved.readOnly) set({ readOnly: true });
        const effectiveScope = resolved.workspaceScope || "local";
        // `workspaceScope` is derived on the Rust side by the single predicate
        // `workspace_scope::remote_scope_declared`, so it is authoritative (F-9) —
        // but it must never be applied on its own. Leaving the remote session's path
        // in `workspace` under a `local` scope is exactly the "local scope + remote
        // workspace" combination that lets the write panels target the wrong
        // filesystem. The remote path is runtime state (`remoteWorkspacePath`); it is
        // never inferred from the shape of a path string.
        const staleRemotePath =
          effectiveScope === "local" &&
          !!remoteWorkspacePath &&
          get().workspace === remoteWorkspacePath;
        set({ workspaceScope: effectiveScope });
        if (staleRemotePath || !get().workspace) {
          const workspace = loadWorkspace(
            resolved.cwd,
            resolved.backendId || BUNDLED_BACKEND_ID,
            effectiveScope,
          );
          set({ workspace });
          void warmSnapshots(workspace);
          if (isTauri()) void get().refreshWorkspaceTrust();
        }
        const conn = await connectionFactory();
        if (epoch !== connectEpoch) {
          // The reset owns this epoch's connection; close ours without touching
          // the newer `connecting` promise, and fail the abandoned attempt.
          discardedConnections.add(conn);
          try {
            conn.close();
          } catch {
            // The socket may already be closed.
          }
          throw new Error("后端已切换，连接已取消");
        }
        let rejectClosed: ((error: Error) => void) | null = null;
        const closed = new Promise<never>((_, reject) => {
          rejectClosed = reject;
        });
        closed.catch(() => {});
        closedSignal = closed;

        conn.onSessionUpdate((notification: SessionNotification) => {
          if (
            !notification ||
            typeof notification.sessionId !== "string" ||
            !notification.update ||
            typeof notification.update !== "object"
          ) {
            return;
          }
          const openReplay = openReplayCaptures.get(notification.sessionId);
          if (
            openReplay &&
            !OPEN_REPLAY_LIVE_UPDATES.has(notification.update.sessionUpdate)
          ) {
            openReplayCaptures.set(
              notification.sessionId,
              applyUpdate(openReplay, notification, {
                forceNewUserMessage: false,
              }),
            );
            return;
          }
          const capture = replayCaptures.get(notification.sessionId);
          if (capture) {
            replayCaptures.set(
              notification.sessionId,
              applyUpdate(capture, notification, {
                forceNewUserMessage: false,
              }),
            );
            return;
          }
          lastActivityBySession.set(notification.sessionId, Date.now());
          const activeSideChat = get().sideChat;
          if (
            activeSideChat &&
            notification.sessionId === activeSideChat.sessionId
          ) {
            const update = notification.update;
            if (update.sessionUpdate === "session_info_update") {
              const goose = (
                update._meta as
                  | { goose?: Record<string, unknown> }
                  | null
                  | undefined
              )?.goose;
              if (goose && "activeRunId" in goose) {
                const runId = goose.activeRunId;
                if (typeof runId === "string" && runId) {
                  set((state) =>
                    state.sideChat
                      ? {
                          sideChat: {
                            ...state.sideChat,
                            status: "streaming",
                            error: null,
                          },
                        }
                      : {},
                  );
                } else {
                  set((state) =>
                    state.sideChat
                      ? { sideChat: { ...state.sideChat, status: "ready" } }
                      : {},
                  );
                  resolvePermissionsForSession(notification.sessionId, {
                    outcome: { outcome: "cancelled" },
                  });
                }
              }
              return;
            }
            if (!SIDE_CHAT_ITEM_UPDATES.has(update.sessionUpdate)) return;
            set((state) =>
              state.sideChat
                ? {
                    sideChat: {
                      ...state.sideChat,
                      items: applyUpdate(state.sideChat.items, notification, {
                        forceNewUserMessage: false,
                      }),
                    },
                  }
                : {},
            );
            return;
          }
          if (
            notification.update.sessionUpdate === "tool_call" ||
            notification.update.sessionUpdate === "tool_call_update"
          ) {
            const event = subagentEvent(notification.update);
            if (event?.kind === "progress") {
              const item = subagentAttentionItem(
                notification.sessionId,
                notification.update.toolCallId,
                event.progress,
                sessionLabel(notification.sessionId),
                Date.now(),
              );
              if (item) addAttention(item);
            }
          }
          if (notification.update.sessionUpdate === "tool_call") {
            if (
              pendingCheckpoints.has(notification.sessionId) &&
              toolMayWrite(notification.update.kind)
            ) {
              racedCheckpoints.add(notification.sessionId);
            }
            publishLocalEvent("tool.start", notification.sessionId, {
              name: notification.update.title,
              kind: notification.update.kind,
            });
          } else if (
            notification.update.sessionUpdate === "tool_call_update" &&
            (notification.update.status === "completed" ||
              notification.update.status === "failed")
          ) {
            publishLocalEvent("tool.end", notification.sessionId, {
              status: notification.update.status,
            });
          }
          if (notification.update.sessionUpdate === "session_info_update") {
            const goose = (
              notification.update._meta as
                | { goose?: Record<string, unknown> }
                | null
                | undefined
            )?.goose;
            if (goose && "activeRunId" in goose) {
              const runId = goose.activeRunId;
              const sessionId = notification.sessionId;
              if (typeof runId === "string" && runId) {
                const started = !activeRunBySession.has(sessionId);
                failedSessions.delete(sessionId);
                activeRunBySession.set(sessionId, runId);
                runningSessions.add(sessionId);
                syncRunning();
                if (started) {
                  publishLocalEvent("turn.start", sessionId, { runId });
                }
              } else {
                const hadActiveRun = activeRunBySession.has(sessionId);
                const failed = failedSessions.delete(sessionId);
                if (hadActiveRun) {
                  publishLocalEvent("turn.end", sessionId, { failed });
                }
                activeRunBySession.delete(sessionId);
                runningSessions.delete(sessionId);
                syncRunning();
                notifyIdle(sessionId);
                resolvePermissionsForSession(sessionId, {
                  outcome: { outcome: "cancelled" },
                });
                if (hadActiveRun && !failed && sessionId !== get().currentId) {
                  addAttention({
                    id: uniqueId("attention"),
                    sessionId,
                    kind: "done",
                    title: "",
                    summary: sessionLabel(sessionId),
                    createdAt: Date.now(),
                    read: false,
                  });
                }
              }
            }
            const queuedSteer = goose?.queuedSteer as
              | { messageId?: unknown }
              | undefined;
            if (
              queuedSteer &&
              typeof queuedSteer.messageId === "string"
            ) {
              pendingSteerMessages.add(queuedSteer.messageId);
            }
            return;
          }
          if (notification.sessionId !== get().currentId) {
            // A background turn keeps streaming into its snapshot, never into
            // the open view.
            const snapshot = takeSnapshot(
              sessionSnapshots,
              notification.sessionId,
            );
            const items = applyUpdate(snapshot?.items ?? [], notification, {
              forceNewUserMessage:
                notification.update.sessionUpdate === "user_message_chunk" &&
                typeof notification.update.messageId === "string" &&
                pendingSteerMessages.delete(notification.update.messageId),
            });
            if (snapshot && items === snapshot.items) return;
            if (!snapshot && items.length === 0) return;
            saveSnapshot(sessionSnapshots, notification.sessionId, {
              items,
              status: snapshot?.status ?? "ready",
              usage: snapshot?.usage ?? null,
              notice: snapshot?.notice ?? null,
              suggestion: snapshot?.suggestion ?? null,
              permission: snapshot?.permission ?? null,
            });
            return;
          }
          if (
            notification.update.sessionUpdate === "tool_call" ||
            notification.update.sessionUpdate === "tool_call_update"
          ) {
            const content = (
              notification.update as { content?: unknown }
            ).content;
            if (content !== undefined) {
              const oauthUrl = parseOAuthUrl(JSON.stringify(content));
              if (oauthUrl) set({ oauth: { url: oauthUrl } });
            }
          }
          if (notification.update.sessionUpdate === "config_option_update") {
            set({ configOptions: notification.update.configOptions });
            return;
          }
          if (notification.update.sessionUpdate === "usage_update") {
            set({
              usage: {
                used: notification.update.used,
                size: notification.update.size,
              },
            });
            return;
          }
          set((state) => ({
            items: applyUpdate(state.items, notification, {
              forceNewUserMessage:
                notification.update.sessionUpdate === "user_message_chunk" &&
                typeof notification.update.messageId === "string" &&
                pendingSteerMessages.delete(notification.update.messageId),
            }),
          }));
        });
        conn.onCustomNotification?.((params) => {
          const custom = params as {
            sessionId?: string;
            update?: {
              sessionUpdate?: string;
              status?: { type?: string; message?: string };
              parentToolCallId?: string;
              event?: unknown;
              messageId?: string;
              usage?: WireUsage;
            };
          };
          const update = custom.update;
          if (
            update?.sessionUpdate === "message_usage" &&
            typeof custom.sessionId === "string" &&
            update.usage
          ) {
            const sessionId = custom.sessionId;
            const usage = update.usage;
            const messageId =
              typeof update.messageId === "string" ? update.messageId : null;
            const previousCompactions =
              get().usageBySession[sessionId]?.session.compactions ?? 0;
            set((state) => ({
              usageBySession: {
                ...state.usageBySession,
                [sessionId]: addSessionUsage(
                  state.usageBySession[sessionId],
                  usage,
                ),
              },
            }));
            if (messageId) {
              patchActiveSession(sessionId, (state) => ({
                items: state.items.map((item) =>
                  item.kind === "assistant" && item.messageId === messageId
                    ? { ...item, usage }
                    : item,
                ),
              }));
            }
            const compactions =
              get().usageBySession[sessionId]?.session.compactions ?? 0;
            if (
              compactions > previousCompactions &&
              sessionId === get().currentId
            ) {
              const items = get().items;
              if (items.length > 0) {
                void writeTranscriptArchive(
                  sessionId,
                  transcriptArchiveContent(sessionId, items),
                );
              }
              patchActiveSession(sessionId, (state) => ({
                items: [
                  ...state.items,
                  {
                    kind: "notice",
                    id: uniqueId("notice"),
                    text: "上下文已压缩",
                  },
                ],
              }));
            }
            return;
          }
          if (
            update?.sessionUpdate === "subagent_task" &&
            typeof custom.sessionId === "string"
          ) {
            const toolCallId = update.parentToolCallId;
            const event = subagentEventFromPayload(update.event);
            if (typeof toolCallId === "string" && event) {
              if (event.kind === "progress") {
                const item = subagentAttentionItem(
                  custom.sessionId,
                  toolCallId,
                  event.progress,
                  sessionLabel(custom.sessionId),
                  Date.now(),
                );
                if (item) addAttention(item);
              }
              patchActiveSession(custom.sessionId, (state) => ({
                items: applyNativeSubagent(state.items, toolCallId, event),
              }));
            }
            return;
          }
          if (
            update?.sessionUpdate === "status_message" &&
            update.status?.message
          ) {
            const message = update.status.message;
            const oauthUrl = parseOAuthUrl(message);
            const notice = localizeEngineNotice(message);
            set(
              oauthUrl
                ? { notice, oauth: { url: oauthUrl } }
                : { notice },
            );
          }
        });
        conn.onClosed(() => {
          if (discardedConnections.has(conn) || initRetryActive) {
            return;
          }
          if (connection === conn) {
            connection = null;
            connecting = null;
            closedSignal = null;
          }
          const runningIds = [...runningSessions];
          activeRunBySession.clear();
          pendingSteerMessages.clear();
          runningSessions.clear();
          syncRunning();
          for (const sessionId of runningIds) {
            notifyIdle(sessionId);
          }
          const wasStreaming = get().status === "streaming";
          resolveAllPermissions({ outcome: { outcome: "cancelled" } });
          cancelPendingElicitations();
          if (wasStreaming) {
            publishLocalEvent("error", null, {
              message: "连接已断开",
              reconnecting: true,
            });
            set((state) => ({
              items: [
                ...state.items,
                {
                  kind: "error",
                  id: uniqueId("error"),
                  text: "连接已断开，正在重连…",
                },
              ],
            }));
          }
          rejectClosed?.(new Error("连接已断开，请重连"));
          if (!connection) {
            if (wasStreaming) reconnectInterrupted = true;
            scheduleReconnect();
          }
        });
        conn.onPermissionRequest((request) => {
          const candidate = request as RequestPermissionRequest;
          const target = candidate?.sessionId;
          if (
            typeof target !== "string" ||
            !Array.isArray(candidate?.options) ||
            candidate.options.length === 0
          ) {
            return Promise.resolve({
              outcome: { outcome: "cancelled" },
            } as RequestPermissionResponse);
          }
          const sideSession = get().sideChat?.sessionId;
          if (sideSession && target === sideSession) {
            return new Promise<RequestPermissionResponse>((resolve) => {
              pendingPermissions.push({
                attentionId: "",
                sessionId: target,
                request: candidate,
                resolve,
              });
              syncSidePermissionState();
            });
          }
          return new Promise<RequestPermissionResponse>((resolve) => {
            const attentionId = uniqueId("attention");
            pendingPermissions.push({
              attentionId,
              sessionId: target,
              request: candidate,
              resolve,
            });
            addAttention({
              id: attentionId,
              sessionId: target,
              kind: "permission",
              title: candidate.toolCall?.title ?? "",
              summary: sessionLabel(target),
              createdAt: Date.now(),
              read: false,
            });
            syncPermissionState();
          });
        });
        conn.onElicitationRequest?.((request) => {
          return new Promise<CreateElicitationResponse>((resolve) => {
            const sessionId = (request as { sessionId?: string }).sessionId ?? "";
            const attentionId = sessionId ? uniqueId("attention") : "";
            pendingElicitations.push({
              attentionId,
              sessionId,
              request,
              resolve,
            });
            if (sessionId) {
              const title = (
                request as {
                  requestedSchema?: { title?: string | null } | null;
                }
              ).requestedSchema?.title?.trim();
              addAttention({
                id: attentionId,
                sessionId,
                kind: "elicitation",
                title: title ?? "",
                summary: sessionLabel(sessionId),
                createdAt: Date.now(),
                read: false,
              });
            }
            syncElicitation();
          });
        });
        connection = conn;
        void cleanupStaleSideSession(conn);
        return conn;
      })().catch((error) => {
        if (epoch === connectEpoch) connecting = null;
        throw error;
      });
    }
    return connecting;
  }

  /**
   * Effective capability of the tracked handshake plus the probe the last call
   * recorded (TECH.md §5, compat §3/§6). `unknown` still attempts: only a
   * deterministic `off` or a failed probe stops the request.
   */
  function backendAvailability(family: CapabilityId): Availability {
    const info = get().backendInfo;
    return effectiveAvailability(
      family,
      info?.agentInfo ?? null,
      info?.agentCapabilities ?? null,
    );
  }

  /**
   * User-initiated goose action: unsupported means the same localized error the
   * absent-method branch already throws, so callers keep their catch behavior.
   * `family: null` covers methods with no capability row yet.
   */
  async function gooseAction<T>(
    family: CapabilityId | null,
    label: string,
    call: () => Promise<T>,
  ): Promise<T> {
    if (family && backendAvailability(family) === "off") {
      throw new Error(`当前后端不支持${label}`);
    }
    const result = await safeRequest(call);
    if (!result.supported) {
      if (family) recordCapabilityProbe(family, false);
      throw new Error(`当前后端不支持${label}`);
    }
    return result.result;
  }

  /**
   * Passive goose fetch: unsupported means the caller's fallback, with no error
   * banner — the semantics the optional features already had.
   */
  async function gooseOptional<T>(
    family: CapabilityId | null,
    fallback: T,
    call: () => Promise<T>,
  ): Promise<T> {
    if (family && backendAvailability(family) === "off") return fallback;
    const result = await safeRequest(call);
    if (!result.supported) {
      if (family) recordCapabilityProbe(family, false);
      return fallback;
    }
    return result.result;
  }

  function discardConnection(conn: AcpConnection) {
    discardedConnections.add(conn);
    if (connection === conn) connection = null;
    connecting = null;
    closedSignal = null;
    try {
      conn.close();
    } catch {
      // The socket may already be closed.
    }
  }

  const CONNECT_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 3000, 5000];

  async function connectWithRetry(): Promise<{
    conn: AcpConnection;
    info: InitializeResponse;
  }> {
    initRetryActive = true;
    const epoch = connectEpoch;
    try {
      let lastError: unknown = null;
      for (
        let attempt = 0;
        attempt <= CONNECT_RETRY_DELAYS_MS.length;
        attempt += 1
      ) {
        let conn: AcpConnection | null = null;
        try {
          conn = await ensureConnection();
          const info = await conn.initialize();
          return { conn, info };
        } catch (error) {
          lastError = error;
          // A reset owns the retry now; do not redial the abandoned backend.
          if (epoch !== connectEpoch) break;
          if (conn) discardConnection(conn);
          if (attempt === CONNECT_RETRY_DELAYS_MS.length) break;
          await new Promise((resolve) =>
            setTimeout(resolve, CONNECT_RETRY_DELAYS_MS[attempt]),
          );
        }
      }
      throw lastError instanceof Error
        ? lastError
        : new Error("websocket error");
    } finally {
      initRetryActive = false;
    }
  }

  async function loadSessions(conn: AcpConnection, epoch: number) {
    const stale = () => epoch !== connectEpoch;
    try {
      if (conn.listAllSessions) {
        const result = (await conn.listAllSessions()) as ListSessionsResponse;
        if (stale()) return;
        set({
          sessions: (result.sessions ?? []).filter(
            (session) => !hiddenSessionIds.has(session.sessionId),
          ),
        });
      } else {
        const result = (await conn.listSessions(
          get().workspace,
        )) as ListSessionsResponse;
        if (stale()) return;
        set({
          sessions: (result.sessions ?? []).filter(
            (session) => !hiddenSessionIds.has(session.sessionId),
          ),
        });
      }
    } catch (error) {
      if (stale()) return;
      set({ error: errorMessage(error) });
    }
  }

  async function promptNow(
    text: string,
    attachments: PromptAttachment[] = [],
  ) {
    cancelReconnect();
    const sessionEpoch = connectEpoch;
    const startWorkspace = get().workspace;
    let sessionId: string | null = get().currentId;
    let checkpoint: Promise<string | null> | null = null;
    try {
      const conn = await ensureConnection();
      if (!sessionId) {
        await get().newSession();
        sessionId = get().currentId;
      }
      if (!sessionId) throw new Error("没有可用的会话");
      if (get().currentId !== sessionId) {
        if (get().workspace !== startWorkspace) {
          set({ notice: "工作区已切换，消息未发送" });
          return;
        }
        enqueueMessage(sessionId, text, attachments);
        return;
      }

      checkpoint = checkpointTurn(startWorkspace, sessionId);
      pendingCheckpoints.add(sessionId);
      const checkpointSessionId = sessionId;
      const checkpointPromise = checkpoint;
      pendingCheckpointPromises.set(checkpointSessionId, checkpointPromise);
      void checkpointPromise.then(() => {
        if (
          pendingCheckpointPromises.get(checkpointSessionId) === checkpointPromise
        ) {
          pendingCheckpoints.delete(checkpointSessionId);
        }
      });
      racedCheckpoints.delete(sessionId);

      const localUserId = uniqueId("user");
      set((state) => ({
        status: "streaming",
        notice: null,
        suggestion: null,
        items: [
          ...state.items,
          {
            kind: "user",
            id: localUserId,
            text,
            attachments:
              attachments.length > 0
                ? attachments.map((attachment) => ({
                    name: attachment.name,
                    kind: attachment.kind,
                    mimeType: attachment.mimeType,
                    dataUrl: attachment.dataUrl,
                    text: attachment.text,
                  }))
                : undefined,
          },
        ],
      }));
      runningSessions.add(sessionId);
      syncRunning();
      set((state) => ({
        usageBySession: {
          ...state.usageBySession,
          [sessionId as string]: resetTurn(
            state.usageBySession[sessionId as string],
          ) ?? { session: emptyUsageTotals(), turn: emptyUsageTotals() },
        },
      }));

      const blocks = promptContent(text, attachments);
      const statusLine = getModelStatusLineEnabled()
        ? harnessStatusLine(
            get().usage,
            get().usageBySession[sessionId]?.session ?? null,
          )
        : null;
      if (statusLine) blocks.unshift({ type: "text", text: statusLine });
      const response = await promptWithWatchdog(conn, sessionId, blocks);
      const promptMessageId = (
        response as
          | {
              _meta?: { goose?: { promptMessageId?: unknown } } | null;
            }
          | undefined
      )?._meta?.goose?.promptMessageId;
      if (typeof promptMessageId === "string" && promptMessageId) {
        patchActiveSession(sessionId, (state) => ({
          items: state.items.map((item) =>
            item.id === localUserId && item.kind === "user"
              ? { ...item, messageId: item.messageId ?? promptMessageId }
              : item,
          ),
        }));
      }
      await loadSessions(conn, sessionEpoch);
      activeRunBySession.delete(sessionId);
      if (get().currentId === sessionId) {
        if (get().status === "streaming") {
          set({ status: "ready" });
        }
        void get().loadContextReport(sessionId);
        const notice = stopNotice(response);
        if (notice) set({ notice });
        await drainQueue(sessionId);
        void maybeSuggestQuestion(sessionId);
      }
    } catch (error) {
      if (sessionId) {
        activeRunBySession.delete(sessionId);
        failedSessions.add(sessionId);
      }
      if (get().currentId === sessionId) {
        patchActiveSession(sessionId, {
          status: "error",
          error: errorMessage(error),
        });
      } else if (
        sessionId &&
        get().sessions.some((session) => session.sessionId === sessionId)
      ) {
        resolvePermissionsForSession(sessionId, {
          outcome: { outcome: "cancelled" },
        });
        attentionItems = removeAttentionForSession(
          attentionItems,
          sessionId,
          "done",
        );
        addAttention({
          id: uniqueId("attention"),
          sessionId,
          kind: "error",
          title: "",
          summary: sessionLabel(sessionId),
          createdAt: Date.now(),
          read: false,
        });
      }
    } finally {
      if (sessionId) {
        runningSessions.delete(sessionId);
        syncRunning();
        notifyIdle(sessionId);
      }
      if (sessionId && checkpoint) {
        const checkpointId = await checkpoint;
        pendingCheckpoints.delete(sessionId);
        pendingCheckpointPromises.delete(sessionId);
        const raced = racedCheckpoints.delete(sessionId);
        if (checkpointId) {
          if (raced) {
            await markSnapshotRaced(startWorkspace, sessionId, checkpointId);
          }
          await finishTurn(startWorkspace, sessionId, checkpointId);
        }
      } else if (sessionId) {
        pendingCheckpoints.delete(sessionId);
        pendingCheckpointPromises.delete(sessionId);
        racedCheckpoints.delete(sessionId);
      }
    }
  }

  /**
   * Releases the scope a remote session claimed, however it ended: a disconnect
   * event, a failed dial, or an explicit user action. Idempotent — the snapshot is
   * taken once at dial time and dropped here, so the `remote://changed` handler and
   * a command's own follow-up cannot switch twice.
   */
  async function releaseRemoteScope(): Promise<void> {
    remoteWorkspacePath = null;
    const before = scopeBeforeRemote;
    scopeBeforeRemote = null;
    if (!before) {
      // None of our sessions ever claimed the scope. `bootstrap()` derives
      // `workspace_scope` from the active backend's kind, so an SSH backend rests in
      // "remote" of its own accord, and rewriting that to "local" would free the write
      // panels against a directory the backend is still serving.
      return;
    }
    if (get().workspaceScope === before.scope && get().workspace === before.workspace) return;
    if (!before.workspace) {
      set({ workspaceScope: before.scope });
      return;
    }
    await get().enterScope(before.scope, before.workspace);
  }

  return {
    status: "connecting",
    backendStatus: null,
    backendInfo: null,
    readOnly: false,
    sessions: [],
    workspace: "",
    workspaceScope: "local",
    remoteState: "idle",
    remoteProfileId: null,
    remoteError: null,
    workspaceTrust: "unknown",
    workspaceTrustLoaded: false,
    workspaceTrustPrompt: null,
    workspaceTrustError: null,
    currentId: null,
    items: [],
    usage: null,
    usageBySession: {},

    contextReport: null,
    queued: 0,
    running: [],
    attention: attentionItems,
    modes: null,
    configOptions: null,
    error: null,
    notice: null,
    suggestion: null,
    permission: null,
    sideChat: null,
    terminalTabs: [],
    activeTerminalId: null,
    elicitation: null,
    oauth: null,
    patchActiveSession,

    async init() {
      cancelReconnect();
      const epoch = connectEpoch;
      set({ status: "connecting", error: null });
      try {
        const { conn, info } = await connectWithRetry();
        if (epoch !== connectEpoch) return;
        // Only the winning attempt may write: a superseded handshake belongs
        // to a backend that is already being torn down.
        set({ backendInfo: info });
        await loadSessions(conn, epoch);
        if (epoch !== connectEpoch) return;
        let currentId = get().currentId;
        if (!currentId) {
          const saved = loadLastSession(get().workspace, backendScope(), get().workspaceScope);
          const session = get().sessions.find(
            (item) => item.sessionId === saved,
          ) as { _meta?: { archivedAt?: string } } | undefined;
          if (session && !session._meta?.archivedAt) {
            currentId = saved;
          }
        }
        if (currentId) {
          await get().openSession(currentId);
        }
        if (epoch !== connectEpoch) return;
        if (get().status !== "error") {
          set({ status: "ready" });
          void get().checkSkillsLock();
        }
      } catch (error) {
        if (epoch !== connectEpoch) return;
        set({ status: "error", error: errorMessage(error) });
      }
    },

    async resetBackend() {
      cancelReconnect();
      // Tear the side chat down on the outgoing connection itself. Going
      // through closeSideChat would await ensureConnection, which can sit in
      // the reconnect retry budget and stall the switch on the old backend.
      const old = connection;
      const side = get().sideChat;
      if (side) {
        // Bump first: in-flight side chat work must not write after an await.
        sideChatEpoch += 1;
        resolvePermissionsForSession(side.sessionId, {
          outcome: { outcome: "cancelled" },
        });
        rememberSideSession(null);
        set({ sideChat: null });
        if (old && side.sessionId) {
          try {
            await old.cancel(side.sessionId);
          } catch {
            // The run may already be finished.
          }
          if (old.deleteSession) {
            try {
              await old.deleteSession(side.sessionId);
            } catch {
              // Best effort: the child is being torn down and the stored id is
              // already cleared, so a failed delete is not worth keeping.
            }
          }
        }
      }
      rememberSideSession(null);
      const abandonedTrust = trustResolver;
      trustResolver = null;
      abandonedTrust?.("cancelled");
      connectEpoch += 1;
      sideChatEpoch += 1;
      resolveAllPermissions({ outcome: { outcome: "cancelled" } });
      cancelPendingElicitations();
      if (connection) discardConnection(connection);
      connecting = null;
      closedSignal = null;
      activeRunBySession.clear();
      runningSessions.clear();
      pendingSteerMessages.clear();
      hiddenSessionIds.clear();
      queuedBySession.clear();
      saveQueued(queuedBySession);
      set({
        status: "connecting",
        // The info belongs to the runtime being left behind.
        backendInfo: null,
        sessions: [],
        workspace: "",
        workspaceTrust: "unknown",
        workspaceTrustLoaded: false,
        workspaceTrustPrompt: null,
        workspaceTrustError: null,
        currentId: null,
        items: [],
        usage: null,
        usageBySession: {},
        contextReport: null,
        queued: 0,
        running: [],
        permission: null,
        sideChat: null,
        modes: null,
        configOptions: null,
        error: null,
        notice: null,
        suggestion: null,
        elicitation: null,
      });
      await get().init();
    },

    /**
     * Single ingestion point for `backend_status` and `backend://changed`.
     * An `error` status only surfaces the banner (FR-015); every other status
     * with a new runtime key means the backend was replaced, so the cached
     * connection, sessions and selection must be dropped (FR-009).
     */
    applyBackendStatus(status) {
      set({ backendStatus: status });
      if (status.state === "error") return;
      const key = `${status.activeId}:${status.kind}:${status.generation}`;
      if (runtimeKey === null) {
        runtimeKey = key;
        return;
      }
      // A `starting` snapshot can still carry the old generation while the
      // profile file already names the new target, so it is not evidence of a
      // replacement: wait for the ready/error that ends the switch.
      if (status.state === "starting") return;
      if (runtimeKey === key) return;
      runtimeKey = key;
      void get().resetBackend();
    },

    async retryBackend() {
      const core = await import("@tauri-apps/api/core");
      if (!core.isTauri()) return;
      try {
        await core.invoke("restart_backend");
      } catch (error) {
        logError("backend-retry", error);
      }
    },

    async restoreBundledBackend() {
      const core = await import("@tauri-apps/api/core");
      if (!core.isTauri()) return;
      try {
        await core.invoke("backend_select", { id: BUNDLED_BACKEND_ID });
      } catch (error) {
        logError("backend-restore-bundled", error);
      }
    },

    applyRemoteStatus(view) {
      const state = normalizeRemoteState(view.state);
      set({
        remoteState: state,
        remoteProfileId: remoteProfileIdFrom(view),
        remoteError: remoteErrorFrom(view),
      });
      if (state === "connected") {
        // The path only comes from the `remote_connect` result, never from the
        // profile: an edited-but-unused `remoteWorkspace` would otherwise be
        // adopted silently. When the promise has not resolved yet, `connectRemote`
        // performs the same call with the path it was handed.
        if (remoteWorkspacePath) {
          void get().enterScope("remote", remoteWorkspacePath);
        }
        return;
      }
      if (state === "idle") {
        void releaseRemoteScope();
      }
    },

    async connectRemote(profileId) {
      if (!isTauri()) return false;
      if (get().remoteState === "connecting") return false;
      // Leaving a remote session for another one, or retrying the same profile:
      // the old ssh child must not outlive the session it was authorised for
      // (FR-011, AC-002). `remote_disconnect` is idempotent, so an idle state
      // costs one no-op round trip. The trigger is a *feature* session, not the
      // scope: `bootstrap()` derives `workspace_scope` from the active backend's kind, so
      // an SSH backend rests in `workspaceScope: "remote"` on its own, and its supervisor
      // sits in the very slot `remote_disconnect` empties (its `take_proxy()` and the
      // `remote_ssh_child` take) — dialling from that state used to kill the backend the
      // user was running.
      if (remoteWorkspacePath || get().remoteState === "connected") {
        await get().disconnectRemote();
      }
      // Snapshot what the UI was on — the scope included — before this session
      // claims it. Taken after the handover above so that a reconnect captures the
      // restored state rather than the previous session's.
      const { workspaceScope, workspace } = get();
      scopeBeforeRemote ??= { scope: workspaceScope, workspace };
      dialCancelRequested = false;
      set({
        remoteState: "connecting",
        remoteProfileId: profileId,
        remoteError: null,
      });
      try {
        const path = await remoteConnect(profileId);
        remoteWorkspacePath = path;
        // FR-005: entering the remote scope is unconditional, even when a local
        // workspace was already open.
        await get().enterScope("remote", path);
        set({
          remoteState: "connected",
          remoteProfileId: profileId,
          remoteError: null,
        });
        return true;
      } catch {
        // Consumed once, so a marker raised by a dial that already ended cannot
        // also excuse the next one's failure.
        const cancelled = dialCancelRequested;
        dialCancelRequested = false;
        // Never inspect the rejection here. Post-spawn it is the child's raw
        // stderr, and pre-spawn it is backend validation text — the UI cannot tell
        // them apart, so the store cannot either, and NFR-005 forbids guessing.
        // Every refusal the user is supposed to see is classified on the Rust side
        // and arrives through `remote://changed`; this fallback only fires when no
        // classified error has been applied yet, because `remote_connect` emits
        // `connecting` before it can ever fail.
        if (get().remoteState !== "error") {
          set(
            cancelled
              ? // The user cancelled and this rejection beat the idle event. Settling
                // on `idle` with no error mirrors what Rust itself did — the
                // `is_cancelled` arm runs `set_remote_state(Idle, None)` — so AC-002
                // holds whichever side of the race arrived first. The profile id goes
                // with it: an `idle` that still names a session would leave that row
                // claiming to be the dialling one, which is the same half-written state
                // the event path avoids by `remoteProfileIdFrom` returning null on idle.
                {
                  remoteState: "idle",
                  remoteProfileId: null,
                  remoteError: null,
                }
              : {
                  remoteState: "error",
                  remoteError: { type: "unknown", details: null, reason: null },
                },
          );
        }
        // A dial that got as far as spawning leaves an authorised ssh child behind
        // if only the scope is rolled back. `remoteWorkspacePath` is set exactly
        // when `remote_connect` resolved, so it is the honest signal that there is
        // something to stop.
        if (remoteWorkspacePath) {
          try {
            await remoteDisconnect();
          } catch (disconnectError) {
            logError("remote-disconnect-after-failure", disconnectError);
          }
        }
        await releaseRemoteScope();
        return false;
      }
    },

    async cancelRemoteConnect() {
      if (!isTauri()) return;
      // Only a dial actually in flight has something for this to stop. The Rust slot
      // is single-shot and the probes register in that same slot, so a cancel raised
      // while idle or connected would spend the handle the next run is waiting on.
      //
      // A repeat press is allowed deliberately. `backend_test_cancel` takes the flag out
      // of the slot, so a second press cannot cancel the *same* run twice — and a cancel
      // that arrived *before* `remote_connect` registered its flag (bootstrap.rs) reached
      // nothing at all, so pressing again is the user's only way out of that dial.
      // Refusing the retry on the strength of the first click is what would strand the
      // panel on `connecting` until the connect timeout, the very failure this control
      // exists for. "Only way out" is not the same as "inert", though: the repeat press
      // is harmless only while nothing new registered in between, and the slot holds
      // whichever run registered last, including a stdio probe started from the 后端 tab.
      // Cross-tab exclusion is not implemented — see `TEST_CANCEL` in bootstrap.rs.
      if (get().remoteState !== "connecting") return;
      // Set before the command goes out: `remote_connect` can reject on a later
      // microtask than the one this call resolves on, and the catch above is what
      // turns that rejection into `idle` rather than `error/unknown`.
      dialCancelRequested = true;
      // Deliberately no optimistic `set` here. Rust owns the connection state; a
      // dial that ignores the cancel because it was past its last check would leave
      // the UI claiming an idle session with a live ssh child (AC-002).
      try {
        await cancelRemoteDial();
      } catch (error) {
        // The command never reached the backend, so nothing was cancelled and the
        // dial's own outcome stands — it must not be excused by a click that failed.
        dialCancelRequested = false;
        logError("remote-connect-cancel", error);
      }
    },

    async disconnectRemote() {
      // The scope handover runs whether or not the stop succeeded — pinning the UI
      // to a remote directory is the worse failure. What must not be faked is the
      // claim of a clean idle: if `remote_disconnect` failed, the child may still be
      // alive, and an "未连接" banner with no retry button hides that. Reported
      // through the existing error fields rather than new state, because the store
      // has no `t()` and must not own copy (FR-010).
      let stopped = true;
      if (isTauri()) {
        try {
          await remoteDisconnect();
        } catch (error) {
          stopped = false;
          logError("remote-disconnect", error);
        }
      }
      set(
        stopped
          ? { remoteState: "idle", remoteProfileId: null, remoteError: null }
          : {
              remoteState: "error",
              remoteError: { type: "unknown", details: null, reason: null },
            },
      );
      // Ordered on purpose: the child is stopped before the scope is handed back,
      // so no ssh process survives the session that authorised it (AC-002).
      await releaseRemoteScope();
    },

    async openSideChat() {
      if (get().readOnly) return;
      if (get().sideChat) return;
      const currentId = get().currentId;
      if (!currentId || !get().workspace) return;
      const epoch = ++sideChatEpoch;
      const sessionEpoch = connectEpoch;
      set({
        sideChat: {
          sessionId: "",
          items: [],
          status: "starting",
          error: null,
          permission: null,
        },
      });
      try {
        const conn = await ensureConnection();
        if (!conn.forkSession) {
          set({
            sideChat: {
              sessionId: "",
              items: [],
              status: "error",
              error: "当前后端不支持分叉会话",
              permission: null,
            },
          });
          return;
        }
        const forked = await conn.forkSession(currentId, cwdForSession(currentId));
        if (epoch !== sideChatEpoch) {
          if (conn.deleteSession) {
            void conn.deleteSession(forked.sessionId).catch(() => {});
          }
          return;
        }
        hiddenSessionIds.add(forked.sessionId);
        rememberSideSession(forked.sessionId);
        if (conn.setMode) {
          try {
            await conn.setMode(forked.sessionId, "approve");
          } catch {
            // Keep the inherited mode; approvals still reach the side panel.
          }
        }
        set({
          sideChat: {
            sessionId: forked.sessionId,
            items: [],
            status: "ready",
            error: null,
            permission: null,
          },
        });
        await loadSessions(conn, sessionEpoch);
      } catch (error) {
        if (epoch !== sideChatEpoch) return;
        set({
          sideChat: {
            sessionId: "",
            items: [],
            status: "error",
            error: errorMessage(error),
            permission: null,
          },
        });
      }
    },

    async closeSideChat() {
      const side = get().sideChat;
      const sessionEpoch = connectEpoch;
      sideChatEpoch += 1;
      set({ sideChat: null });
      if (!side || !side.sessionId) return;
      const id = side.sessionId;
      hiddenSessionIds.delete(id);
      rememberSideSession(null);
      resolvePermissionsForSession(id, {
        outcome: { outcome: "cancelled" },
      });
      try {
        const conn = await ensureConnection();
        try {
          await conn.cancel(id);
        } catch {
          // The run may already be finished.
        }
        if (!conn.deleteSession) {
          hiddenSessionIds.add(id);
          rememberSideSession(id);
          return;
        }
        try {
          await conn.deleteSession(id);
          await loadSessions(conn, sessionEpoch);
        } catch {
          hiddenSessionIds.add(id);
          rememberSideSession(id);
        }
      } catch {
        hiddenSessionIds.add(id);
        rememberSideSession(id);
      }
    },

    async sendSideMessage(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      const side = get().sideChat;
      if (
        !side ||
        !side.sessionId ||
        side.status === "streaming" ||
        side.status === "starting"
      ) {
        return;
      }
      const sessionId = side.sessionId;
      const userId = uniqueId("user");
      set((state) =>
        state.sideChat && state.sideChat.sessionId === sessionId
          ? {
              sideChat: {
                ...state.sideChat,
                status: "streaming",
                error: null,
                items: [
                  ...state.sideChat.items,
                  { kind: "user", id: userId, text: trimmed },
                ],
              },
            }
          : {},
      );
      try {
        const conn = await ensureConnection();
        await promptWithWatchdog(conn, sessionId, [
          { type: "text", text: trimmed },
        ]);
      } catch (error) {
        set((state) =>
          state.sideChat && state.sideChat.sessionId === sessionId
            ? {
                sideChat: {
                  ...state.sideChat,
                  status: "error",
                  error: errorMessage(error),
                },
              }
            : {},
        );
      } finally {
        set((state) =>
          state.sideChat &&
          state.sideChat.sessionId === sessionId &&
          state.sideChat.status === "streaming"
            ? { sideChat: { ...state.sideChat, status: "ready" } }
            : {},
        );
      }
    },

    async cancelSideChat() {
      const side = get().sideChat;
      if (!side || !side.sessionId) return;
      try {
        const conn = await ensureConnection();
        await conn.cancel(side.sessionId);
      } catch {
        // Ignore cancel failures; the turn may already be over.
      }
      set((state) =>
        state.sideChat && state.sideChat.sessionId === side.sessionId
          ? { sideChat: { ...state.sideChat, status: "ready" } }
          : {},
      );
    },

    addTerminalTab(tab) {
      set((state) => ({
        terminalTabs: [...state.terminalTabs, tab],
        activeTerminalId: tab.id,
      }));
    },

    removeTerminalTab(id) {
      set((state) => {
        const index = state.terminalTabs.findIndex((tab) => tab.id === id);
        const terminalTabs = state.terminalTabs.filter((tab) => tab.id !== id);
        const activeTerminalId =
          state.activeTerminalId === id
            ? (terminalTabs[Math.max(0, index - 1)]?.id ??
              terminalTabs[0]?.id ??
              null)
            : state.activeTerminalId;
        return { terminalTabs, activeTerminalId };
      });
    },

    setActiveTerminalId(id) {
      set({ activeTerminalId: id });
    },

    clearTerminalTabs() {
      set({ terminalTabs: [], activeTerminalId: null });
    },

    clearSuggestion() {
      set({ suggestion: null });
    },

    answerSidePermission(optionId) {
      const side = get().sideChat;
      if (!side || !side.sessionId) return;
      get().answerPermissionForSession(side.sessionId, optionId);
      syncSidePermissionState();
    },

    rejectSidePermission() {
      const side = get().sideChat;
      if (!side || !side.sessionId) return;
      resolvePermissionsForSession(side.sessionId, {
        outcome: { outcome: "cancelled" },
      });
      syncSidePermissionState();
    },

    async newSession(recipeId) {
      if (get().readOnly) {
        set({ error: "只读连接无法创建会话" });
        return;
      }
      if (get().sideChat) void get().closeSideChat();
      cancelReconnect();
      try {
        const conn = await ensureConnection();
        const created = await conn.newSession(
          get().workspace,
          resolveMcpServers(),
          recipeId,
        );
        set({
          currentId: created.sessionId,
          items: [],
          queued: 0,
          status: "ready",
          modes: created.modes ?? null,
          configOptions: created.configOptions ?? null,
          usage: null,

          contextReport: null,
          error: null,
          notice: null,
        });
        syncPermissionState();
        activeRunBySession.delete(created.sessionId);
        runningSessions.delete(created.sessionId);
        syncRunning();

        const preferredMode = getDefaultMode();
        const availableModes = created.modes?.availableModes ?? [];
        if (
          created.modes &&
          created.modes.currentModeId !== preferredMode &&
          availableModes.some((mode) => mode.id === preferredMode)
        ) {
          try {
            await conn.setMode(created.sessionId, preferredMode);
            set({
              modes: { ...created.modes, currentModeId: preferredMode },
            });
          } catch {
            // Keep the backend default mode.
          }
        }

        const savedProvider = loadLastProvider();
        const configOptions = created.configOptions as
          | Array<{ id: string; currentValue?: string }>
          | undefined;
        const currentProvider = configOptions?.find(
          (option) => option.id === "provider",
        )?.currentValue;
        if (savedProvider && savedProvider !== currentProvider) {
          await get().setProvider(savedProvider);
        }

        const providerId = configValue(get().configOptions, "provider");
        const savedModel = providerId ? loadLastModel(providerId) : null;
        if (
          savedModel &&
          modelAvailable(get().configOptions, savedModel) &&
          configValue(get().configOptions, "model") !== savedModel
        ) {
          await get().setModel(savedModel);
        }
      } catch (error) {
        set({ status: "error", error: errorMessage(error) });
      }
    },

    async renameSession(id, title) {
      const sessionEpoch = connectEpoch;
      try {
        const conn = await ensureConnection();
        if (!conn.renameSession) {
          throw new Error("当前后端不支持重命名会话");
        }
        await gooseAction("sessionOps", "重命名会话", () =>
          conn.renameSession!(id, title),
        );
        await loadSessions(conn, sessionEpoch);
      } catch (error) {
        set({ error: errorMessage(error) });
        throw error;
      }
    },

    async forkFromMessage(itemId) {
      const sessionEpoch = connectEpoch;
      const item = get().items.find((entry) => entry.id === itemId);
      if (
        !item ||
        (item.kind !== "user" && item.kind !== "assistant") ||
        !item.messageId
      ) {
        return;
      }
      const currentId = get().currentId;
      if (
        !currentId ||
        get().status === "streaming" ||
        activeRunBySession.has(currentId)
      ) {
        return;
      }
      try {
        const conn = await ensureConnection();
        if (!conn.forkSession) return;
        const cwd = cwdForSession(currentId);
        const seedCount =
          get().items.findIndex((entry) => entry.id === itemId) + 1;
        const forked = await conn.forkSession(currentId, cwd, item.messageId);
        if (seedCount > 0) {
          recordBranchSeed(forked.sessionId, seedCount);
        }
        await loadSessions(conn, sessionEpoch);
        const source = get().sessions.find(
          (session) => session.sessionId === currentId,
        );
        const name = nextBranchName(
          source?.title ?? "会话",
          get().sessions,
          currentId,
          forked.sessionId,
        );
        if (conn.renameSession) {
          await gooseOptional("sessionOps", undefined, () =>
            conn.renameSession!(forked.sessionId, name),
          );
        }
        await loadSessions(conn, sessionEpoch);
        await get().openSession(forked.sessionId);
        set({ notice: "已创建分支" });
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async moveSession(id, workingDir) {
      const sessionEpoch = connectEpoch;
      try {
        const conn = await ensureConnection();
        if (!conn.updateSessionWorkingDir) {
          throw new Error("当前后端不支持移动会话");
        }
        await gooseAction("sessionOps", "移动会话", () =>
          conn.updateSessionWorkingDir!(id, workingDir),
        );
        forgetLastSession(id, backendScope());
        await loadSessions(conn, sessionEpoch);
      } catch (error) {
        set({ error: errorMessage(error) });
        throw error;
      }
    },

    async deleteSession(id) {
      const sessionEpoch = connectEpoch;
      try {
        const conn = await ensureConnection();
        if (!conn.deleteSession) {
          throw new Error("当前后端不支持删除会话");
        }
        await quiesceSession(id);
        await conn.deleteSession(id);
        resolvePermissionsForSession(id, {
          outcome: { outcome: "cancelled" },
        });
        attentionItems = removeAttentionForSession(attentionItems, id);
        publishAttention();
        forgetLastSession(id, backendScope());
        forgetBranchSeed(id);
        const removingCurrent = get().currentId === id;
        await loadSessions(conn, sessionEpoch);
        if (removingCurrent) {
          queuedBySession.delete(id);
          activeRunBySession.delete(id);
          runningSessions.delete(id);
          syncRunning();
          saveQueued(queuedBySession);
          set({
            currentId: null,
            items: [],
            usage: null,

            contextReport: null,
            queued: 0,
            status: "ready",
          });
          syncPermissionState();
        }
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async archiveSession(id) {
      const sessionEpoch = connectEpoch;
      try {
        const conn = await ensureConnection();
        if (!conn.archiveSession) {
          throw new Error("当前后端不支持归档会话");
        }
        await quiesceSession(id);
        await gooseAction("sessionOps", "归档会话", () =>
          conn.archiveSession!(id),
        );
        resolvePermissionsForSession(id, {
          outcome: { outcome: "cancelled" },
        });
        attentionItems = removeAttentionForSession(attentionItems, id);
        publishAttention();
        forgetLastSession(id, backendScope());
        const archivingCurrent = get().currentId === id;
        await loadSessions(conn, sessionEpoch);
        if (archivingCurrent) {
          queuedBySession.delete(id);
          activeRunBySession.delete(id);
          runningSessions.delete(id);
          syncRunning();
          saveQueued(queuedBySession);
          set({
            currentId: null,
            items: [],
            usage: null,

            contextReport: null,
            queued: 0,
            status: "ready",
          });
          syncPermissionState();
        }
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async unarchiveSession(id) {
      const sessionEpoch = connectEpoch;
      try {
        const conn = await ensureConnection();
        if (!conn.unarchiveSession) {
          throw new Error("当前后端不支持恢复会话");
        }
        await gooseAction("sessionOps", "恢复会话", () =>
          conn.unarchiveSession!(id),
        );
        await loadSessions(conn, sessionEpoch);
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async exportSession(id, format) {
      const conn = await ensureConnection();
      // Static `off` short-circuits before the idle wait: the user should not
      // sit through 15s of awaitIdle to learn the backend cannot export.
      if (!conn.exportSession || backendAvailability("sessionOps") === "off") {
        throw new Error("当前后端不支持导出会话");
      }
      const idle = await awaitIdle(id, 15000);
      if (!idle) {
        set({ notice: "导出时回复仍在生成，内容可能不完整" });
      }
      try {
        return await gooseAction("sessionOps", "导出会话", () =>
          conn.exportSession!(id, format),
        );
      } catch (error) {
        set({ error: errorMessage(error) });
        throw error;
      }
    },

    async searchSessions(query) {
      const conn = await ensureConnection();
      if (conn.searchSessions) {
        const result = (await conn.searchSessions(query)) as ListSessionsResponse;
        return result.sessions ?? [];
      }
      const keyword = query.trim().toLowerCase();
      if (!keyword) return get().sessions;
      return get().sessions.filter((session) =>
        (session.title ?? session.sessionId).toLowerCase().includes(keyword),
      );
    },

    async listSchedules() {
      const conn = await ensureConnection();
      if (!conn.listSchedules) {
        throw new Error("当前后端不支持定时计划");
      }
      return gooseAction("schedules", "定时计划", () => conn.listSchedules!());
    },

    async createSchedule(input) {
      const conn = await ensureConnection();
      if (!conn.createSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.createSchedule!(input),
      );
    },

    async updateSchedule(id, cron) {
      const conn = await ensureConnection();
      if (!conn.updateSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.updateSchedule!(id, cron),
      );
    },

    async deleteSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.deleteSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.deleteSchedule!(id),
      );
    },

    async pauseSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.pauseSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () => conn.pauseSchedule!(id));
    },

    async unpauseSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.unpauseSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.unpauseSchedule!(id),
      );
    },

    async runScheduleNow(id) {
      const conn = await ensureConnection();
      if (!conn.runScheduleNow) {
        throw new Error("当前后端不支持定时计划");
      }
      return gooseAction("schedules", "定时计划", () =>
        conn.runScheduleNow!(id),
      );
    },

    async listScheduleSessions(id, limit = 5) {
      const conn = await ensureConnection();
      if (!conn.listScheduleSessions) {
        return [];
      }
      const result = await gooseOptional<ListSessionsResponse>(
        "schedules",
        { sessions: [] },
        async () =>
          (await conn.listScheduleSessions!(id, limit)) as ListSessionsResponse,
      );
      return result.sessions ?? [];
    },

    async listRecipes() {
      const conn = await ensureConnection();
      if (!conn.listRecipes) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.listRecipes!());
    },

    async saveRecipe(recipe, id) {
      const conn = await ensureConnection();
      if (!conn.saveRecipe) {
        throw new Error("当前后端不支持配方");
      }
      const saved = await gooseAction("recipes", "配方", () =>
        conn.saveRecipe!(recipe, id),
      );
      return saved.id;
    },

    async decodeRecipe(deeplink) {
      const conn = await ensureConnection();
      if (!conn.decodeRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () =>
        conn.decodeRecipe!(deeplink),
      );
    },

    async parseRecipe(content) {
      const conn = await ensureConnection();
      if (!conn.parseRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.parseRecipe!(content));
    },

    async encodeRecipe(recipe) {
      const conn = await ensureConnection();
      if (!conn.encodeRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.encodeRecipe!(recipe));
    },

    async recipeToYaml(recipe) {
      const conn = await ensureConnection();
      if (!conn.recipeToYaml) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.recipeToYaml!(recipe));
    },

    async deleteRecipe(id) {
      const conn = await ensureConnection();
      if (!conn.deleteRecipe) {
        throw new Error("当前后端不支持配方");
      }
      await gooseAction("recipes", "配方", () => conn.deleteRecipe!(id));
    },

    async listExtensions() {
      const conn = await ensureConnection();
      if (!conn.listExtensions) {
        throw new Error("当前后端不支持扩展管理");
      }
      return gooseAction("extensions", "扩展管理", () => conn.listExtensions!());
    },

    async setExtensionEnabled(configKey, enabled) {
      const conn = await ensureConnection();
      if (!conn.setExtensionEnabled) {
        throw new Error("当前后端不支持扩展管理");
      }
      await gooseAction("extensions", "扩展管理", () =>
        conn.setExtensionEnabled!(configKey, enabled),
      );
    },

    async addExtension(extension, enabled) {
      const conn = await ensureConnection();
      if (!conn.addExtension) {
        throw new Error("当前后端不支持扩展管理");
      }
      await gooseAction("extensions", "扩展管理", () =>
        conn.addExtension!(extension, enabled),
      );
    },

    async removeExtension(configKey) {
      const conn = await ensureConnection();
      if (!conn.removeExtension) {
        throw new Error("当前后端不支持扩展管理");
      }
      await gooseAction("extensions", "扩展管理", () =>
        conn.removeExtension!(configKey),
      );
    },

    async listSkills() {
      const conn = await ensureConnection();
      if (!conn.listSkills) {
        throw new Error("当前后端不支持技能");
      }
      return gooseAction("skills", "技能", () =>
        conn.listSkills!(get().workspace),
      );
    },

    async listSkillLayers() {
      const conn = await ensureConnection();
      // One request: layered list preferred, plain list as the older fallback.
      return gooseAction("skills", "技能", async () => {
        if (conn.listSkillLayers) {
          return conn.listSkillLayers(get().workspace);
        }
        if (conn.listSkills) {
          return conn.listSkills(get().workspace);
        }
        throw new Error("当前后端不支持技能");
      });
    },

    async createSkill(input) {
      const conn = await ensureConnection();
      if (!conn.createSkill) {
        throw new Error("当前后端不支持技能");
      }
      await gooseAction("skills", "技能", () =>
        conn.createSkill!(input, get().workspace),
      );
    },

    async updateSkill(entry, input) {
      const conn = await ensureConnection();
      if (!conn.updateSkill) {
        throw new Error("当前后端不支持技能");
      }
      await gooseAction("skills", "技能", () => conn.updateSkill!(entry, input));
    },

    async deleteSkill(entry) {
      const conn = await ensureConnection();
      if (!conn.deleteSkill) {
        throw new Error("当前后端不支持技能");
      }
      await gooseAction("skills", "技能", () => conn.deleteSkill!(entry));
    },

    async exportSkill(entry) {
      const conn = await ensureConnection();
      if (!conn.exportSkill) {
        throw new Error("当前后端不支持技能");
      }
      return gooseAction("skills", "技能", () => conn.exportSkill!(entry));
    },

    async importSkill(data, global) {
      const conn = await ensureConnection();
      if (!conn.importSkill) {
        throw new Error("当前后端不支持技能");
      }
      const imported = await gooseAction("skills", "技能", () =>
        conn.importSkill!(data, get().workspace, global),
      );
      return imported;
    },

    async listApps() {
      const conn = await ensureConnection();
      if (!conn.listApps) {
        throw new Error("当前后端不支持应用");
      }
      return gooseAction("apps", "应用", () => conn.listApps!());
    },

    async importApp(html) {
      const conn = await ensureConnection();
      if (!conn.importApp) {
        throw new Error("当前后端不支持应用");
      }
      const result = await gooseAction("apps", "应用", () =>
        conn.importApp!(html),
      );
      return result.name;
    },

    async exportApp(name) {
      const conn = await ensureConnection();
      if (!conn.exportApp) {
        throw new Error("当前后端不支持应用");
      }
      return gooseAction("apps", "应用", () => conn.exportApp!(name));
    },

    async deleteApp(name) {
      const conn = await ensureConnection();
      if (!conn.deleteApp) {
        throw new Error("当前后端不支持应用");
      }
      await gooseAction("apps", "应用", () => conn.deleteApp!(name));
    },

    async listSlashCommands() {
      const conn = await ensureConnection();
      if (!conn.listSlashCommands) {
        return [];
      }
      try {
        const commands = await gooseOptional<SlashCommand[]>(null, [], () =>
          conn.listSlashCommands!(get().workspace, get().currentId ?? undefined),
        );
        if (!conn.listSkills) return commands;
        try {
          const skills = await gooseOptional<SkillEntry[] | null>(
            "skills",
            null,
            () => conn.listSkills!(get().workspace),
          );
          if (!skills) return commands;
          return filterUserInvocableCommands(commands, skills);
        } catch {
          return commands;
        }
      } catch {
        return [];
      }
    },

    async listTools(sessionId) {
      try {
        const conn = await ensureConnection();
        if (!conn.listTools) return [];
        return await gooseOptional<ToolListItem[]>("tools", [], () =>
          conn.listTools!(sessionId),
        );
      } catch (error) {
        set({ error: errorMessage(error) });
        return [];
      }
    },

    async listAgentMentions(options) {
      try {
        const conn = await ensureConnection();
        if (!conn.listAgentMentions) return [];
        return await gooseOptional<AgentMention[]>(null, [], () =>
          conn.listAgentMentions!(options),
        );
      } catch {
        return [];
      }
    },

    async loadContextReport(sessionId) {
      const id = sessionId ?? get().currentId;
      if (!id) return;
      try {
        const conn = await ensureConnection();
        if (!conn.getContextReport) return;
        const report = await gooseOptional<ContextReport | undefined>(
          "contextReport",
          undefined,
          () => conn.getContextReport!(id),
        );
        if (!report) return;
        if (get().currentId === id) set({ contextReport: report });
      } catch {
        // The status bar keeps showing the usage number when the report fails.
      }
    },

    async setToolPermissions(entries) {
      try {
        const conn = await ensureConnection();
        if (!conn.setToolPermissions) return;
        const applied = await gooseOptional<boolean>("tools", false, async () => {
          await conn.setToolPermissions!(entries);
          return true;
        });
        if (!applied) return;
        set({ notice: "工具权限已更新" });
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async loadSessionItems(id) {
      if (get().currentId === id) return get().items;
      const conn = await ensureConnection();
      const items: TranscriptItem[] = [];
      replayCaptures.set(id, items);
      try {
        await conn.loadSession(
          id,
          cwdForSession(id),
          resolveMcpServers(),
        );
        return replayCaptures.get(id) ?? items;
      } finally {
        replayCaptures.delete(id);
      }
    },

    async openSession(id: string) {
      if (get().currentId === id && get().status === "streaming") return;
      if (get().sideChat && get().currentId !== id) void get().closeSideChat();
      const inFlight = loadingSessions.get(id);
      if (inFlight) {
        if (get().currentId !== id) {
          // Its own load is replaying right now, so the view stays empty and
          // the replay the in-flight load already owns fills it.
          saveLeavingSnapshot(id);
          set({
            currentId: id,
            items: [],
            usage: null,

            contextReport: null,
            error: null,
            notice: null,
            suggestion: null,
            status: activeRunBySession.has(id) ? "streaming" : "ready",
          });
          syncQueued();
          syncPermissionState();
          markSessionAttentionRead(id);
          resumedLoads.add(id);
        }
        return inFlight;
      }
      let release!: () => void;
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      loadingSessions.set(id, done);
      cancelReconnect();
      set((state) => {
        const usageBySession = { ...state.usageBySession };
        delete usageBySession[id];
        return { usageBySession };
      });
      saveLeavingSnapshot(id);
      const snapshot = takeSnapshot(sessionSnapshots, id);
      set({
        currentId: id,
        items: snapshot ? [...snapshot.items] : [],
        usage: snapshot?.usage ?? null,

        contextReport: null,
        error: null,
        notice: snapshot?.notice ?? null,
        suggestion: snapshot?.suggestion ?? null,
        status: activeRunBySession.has(id) ? "streaming" : "ready",
      });
      syncQueued();
      syncPermissionState();
      markSessionAttentionRead(id);
      // The reload replays the persisted transcript; keep it aside and swap it
      // in once it is complete so the restored view is never duplicated.
      let openCapture: TranscriptItem[] | null = null;
      if (snapshot) {
        openCapture = [];
        openReplayCaptures.set(id, openCapture);
      }
      try {
        const conn = await ensureConnection();
        const cwd = cwdForSession(id);
        const loaded = await conn.loadSession(
          id,
          cwd,
          resolveMcpServers(),
        );
        if (openCapture) {
          const capturedReplay = openReplayCaptures.get(id) ?? openCapture;
          openReplayCaptures.delete(id);
          openCapture = null;
          // Server-authoritative: the replay replaces the preview wholesale
          // rather than being merged, because applyUpdate/appendText does not
          // dedupe by messageId. Live chunks that arrive after the response are
          // appended once to this already-reconciled view.
          if (get().currentId === id) set({ items: capturedReplay });
        }
        set((state) => {
          const current = state.usageBySession[id];
          const reset = resetTurn(current);
          if (!reset || reset === current) return {};
          return {
            usageBySession: { ...state.usageBySession, [id]: reset },
          };
        });
        let configOptions = loaded.configOptions ?? get().configOptions;
        if (!configOptions) {
          const session = get().sessions.find((item) => item.sessionId === id) as
            | { _meta?: { providerId?: string; modelId?: string } }
            | undefined;
          const meta = session?._meta;
          const providerId = meta?.providerId ?? loadLastProvider();
          if (providerId) {
            const response = await conn.setConfigOption(
              id,
              "provider",
              providerId,
            );
            configOptions = configOptionsFrom(response) ?? configOptions;
            if (meta?.modelId) {
              const modelResponse = await conn.setConfigOption(
                id,
                "model",
                meta.modelId,
              );
              configOptions =
                configOptionsFrom(modelResponse) ?? configOptions;
            }
          }
        }
        if (get().currentId !== id) return;
        const resumed = resumedLoads.has(id);
        set({
          modes: loaded.modes ?? get().modes,
          configOptions,
        });
        saveLastSession(cwd, id, backendScope(), get().workspaceScope);
        if (
          !resumed &&
          get().currentId === id &&
          get().status !== "streaming" &&
          !activeRunBySession.get(id)
        ) {
          const marker = interruptedMarker(get().items);
          if (marker) {
            set((state) => ({ items: [...state.items, marker] }));
          }
        }
        if (!resumed && get().currentId === id) {
          // Let init() finish settling the connection status before a queued
          // follow-up starts another turn.
          setTimeout(() => {
            void drainQueue(id);
          }, 0);
        }
      } catch (error) {
        if (get().currentId === id) {
          set({ status: "error", error: errorMessage(error) });
        }
      } finally {
        if (openCapture) openReplayCaptures.delete(id);
        const needsRefresh =
          resumedLoads.delete(id) && get().currentId === id;
        release();
        if (loadingSessions.get(id) === done) loadingSessions.delete(id);
        if (needsRefresh) {
          setTimeout(() => {
            void get().openSession(id);
          }, 0);
        }
      }
    },

    async setWorkspace(path: string) {
      if (get().status === "streaming") return;
      // Every caller of this hands over a *local* path (folder picker, recent
      // project, new project). Under a live remote session that would leave
      // `workspace` local while the scope stayed "remote", and the panels gate on
      // scope — so a real folder would render read-only and the remote row would
      // name a path it is not serving. FR-011 makes the switch itself the
      // disconnect, in that order: the child has to die before the scope moves.
      // The trigger is `remoteWorkspacePath`, not the scope: `bootstrap()` reports
      // `workspace_scope` from the active backend's kind, so an SSH backend sits
      // in "remote" permanently with `remoteState` still `idle`, and its
      // supervisor — stored by the SSH branch of `apply_external_locked` — occupies the
      // same slot `remote_disconnect` empties. Gating on scope would kill a backend the
      // user never asked to drop. This path is set only by `connectRemote` when
      // `remote_connect` resolves, and cleared by `releaseRemoteScope`.
      if (remoteWorkspacePath) await get().disconnectRemote();
      if (get().sideChat) void get().closeSideChat();

      let trust: WorkspaceTrust | "unknown" = "unknown";
      if (isTauri()) {
        let status: WorkspaceTrust | null = null;
        try {
          status = await getWorkspaceTrust(path);
        } catch {
          status = null;
        }
        if (status === null) {
          const decision = await requestWorkspaceTrust(path);
          if (decision === "cancelled") return;
          trust = decision;
        } else {
          trust = status;
        }
      }

      saveWorkspace(path, backendScope(), get().workspaceScope);
      resolveAllPermissions({ outcome: { outcome: "cancelled" } });
      if (connection) {
        for (const sessionId of activeRunBySession.keys()) {
          try {
            await connection.cancel(sessionId);
          } catch {
            // The run may already have ended.
          }
        }
      }
      queuedBySession.clear();
      saveQueued(queuedBySession);
      activeRunBySession.clear();
      pendingSteerMessages.clear();
      runningSessions.clear();
      syncRunning();
      set({
        workspace: path,
        workspaceTrust: trust,
        workspaceTrustLoaded: true,
        workspaceTrustError: null,
        currentId: null,
        items: [],
        usage: null,

        contextReport: null,
        queued: 0,
        permission: null,
        error: null,
        notice: null,
      });
      void warmSnapshots(path);

      try {
        await get().init();
      } catch (error) {
        set({ status: "error", error: errorMessage(error) });
      }
    },

    async enterScope(scope: "local" | "remote", cwd: string) {
      cancelReconnect();
      // Mirror `resetBackend`'s teardown order: the sessions, the side chat and the
      // pending permission/elicitation promises all belong to the runtime being left
      // behind, so they must not survive into the new scope (AC-011 / AC-009).
      const old = connection;
      const side = get().sideChat;
      if (side) {
        // Bump first: in-flight side chat work must not write after an await.
        sideChatEpoch += 1;
        resolvePermissionsForSession(side.sessionId, {
          outcome: { outcome: "cancelled" },
        });
        rememberSideSession(null);
        set({ sideChat: null });
        if (old && side.sessionId) {
          try {
            await old.cancel(side.sessionId);
          } catch {
            // The run may already be finished.
          }
          if (old.deleteSession) {
            try {
              await old.deleteSession(side.sessionId);
            } catch {
              // Best effort: the child is being left behind and the stored id is
              // already cleared, so a failed delete is not worth keeping.
            }
          }
        }
      }
      rememberSideSession(null);
      const abandonedTrust = trustResolver;
      trustResolver = null;
      abandonedTrust?.("cancelled");
      connectEpoch += 1;
      sideChatEpoch += 1;
      resolveAllPermissions({ outcome: { outcome: "cancelled" } });
      cancelPendingElicitations();
      if (connection) discardConnection(connection);
      connecting = null;
      closedSignal = null;
      activeRunBySession.clear();
      runningSessions.clear();
      pendingSteerMessages.clear();
      hiddenSessionIds.clear();
      queuedBySession.clear();
      syncRunning();
      set({
        workspaceScope: scope,
        workspace: cwd,
        workspaceTrust: "unknown",
        workspaceTrustLoaded: false,
        workspaceTrustPrompt: null,
        workspaceTrustError: null,
        sessions: [],
        currentId: null,
        items: [],
        usage: null,
        contextReport: null,
        queued: 0,
        permission: null,
        sideChat: null,
        elicitation: null,
        error: null,
        notice: null,
      });
      // `zoder.workspace` is keyed by backend id only (`workspace.ts:scopedKey`),
      // so writing the remote path here would overwrite the local workspace in the
      // same slot. On the next boot the scope is `local` again — the ssh child died
      // with the app — and `ensureConnection` would open the remote path as a local
      // directory, with nothing left to recover from (FR-011 / AC-011). The remote
      // path is runtime state; `remoteWorkspacePath` already holds it.
      if (scope === "local") saveWorkspace(cwd, backendScope(), scope);
    },

    async answerWorkspaceTrust(decision) {
      const resolver = trustResolver;
      if (!resolver) return;
      const prompt = get().workspaceTrustPrompt;

      if (decision !== "cancelled" && prompt) {
        try {
          await setWorkspaceTrust(prompt.path, decision === "trusted");
        } catch (error) {
          // Keep the dialog open so the user can retry or cancel; the
          // pending `setWorkspace` promise stays unresolved.
          const message = errorMessage(error);
          set({ workspaceTrustError: message, error: message });
          return;
        }
      }
      trustResolver = null;
      set({ workspaceTrustPrompt: null, workspaceTrustError: null });
      resolver(decision);
    },

    async refreshWorkspaceTrust(path?: string) {
      if (!isTauri()) {
        set({ workspaceTrustLoaded: true });
        return;
      }
      const target = path ?? get().workspace;
      if (!target) {
        set({ workspaceTrust: "unknown", workspaceTrustLoaded: true });
        return;
      }
      try {
        const status = await getWorkspaceTrust(target);
        set({ workspaceTrust: status ?? "unknown", workspaceTrustLoaded: true });
      } catch {
        set({ workspaceTrust: "unknown", workspaceTrustLoaded: true });
      }
    },

    async send(text: string, attachments: PromptAttachment[] = []) {
      if (get().readOnly) {
        set({ error: "只读连接无法发送消息" });
        return;
      }
      if (!get().workspace) {
        set({ status: "error", error: "请先选择工作区" });
        return;
      }
      const sessionId = get().currentId;
      const runId = sessionId ? activeRunBySession.get(sessionId) : undefined;
      if (sessionId && (get().status === "streaming" || runId)) {
        enqueueMessage(sessionId, text, attachments);
        return;
      }
      if (sessionId) {
        const pending = queuedBySession.get(sessionId);
        if (pending && pending.length > 0) {
          pending.push({ text, attachments });
          const next = takeQueued(sessionId);
          if (next) await promptNow(next.text, next.attachments);
          return;
        }
      }
      await promptNow(text, attachments);
    },

    async steer(text: string, attachments: PromptAttachment[] = []) {
      if (get().readOnly) {
        set({ error: "只读连接无法发送消息" });
        return;
      }
      if (!get().workspace) {
        set({ status: "error", error: "请先选择工作区" });
        return;
      }
      const sessionId = get().currentId;
      const runId = sessionId ? activeRunBySession.get(sessionId) : undefined;
      if (
        !sessionId ||
        !runId
      ) {
        await get().send(text, attachments);
        return;
      }
      try {
        const conn = await ensureConnection();
        if (!conn.steer) {
          await get().send(text, attachments);
          return;
        }
        const blocks = promptContent(text, attachments);
        const statusLine = getModelStatusLineEnabled()
          ? harnessStatusLine(
              get().usage,
              get().usageBySession[sessionId]?.session ?? null,
            )
          : null;
        if (statusLine) blocks.unshift({ type: "text", text: statusLine });
        await gooseAction("sessionOps", "插话", () =>
          conn.steer!(sessionId, blocks, runId),
        );
        set({ notice: "已插话，将在下一步生效" });
      } catch {
        // The run may have finished between the update and this request.
        // Queue it as a normal follow-up instead of losing the message.
        activeRunBySession.delete(sessionId);
        enqueueMessage(sessionId, text, attachments);
        void drainQueue(sessionId);
      }
    },

    async regenerate() {
      if (get().status === "streaming") return;
      cancelReconnect();
      const sessionEpoch = connectEpoch;
      const items = get().items;
      let lastUser = -1;
      for (let index = items.length - 1; index >= 0; index -= 1) {
        if (items[index].kind === "user") {
          lastUser = index;
          break;
        }
      }
      if (lastUser < 0) return;
      const userItem = items[lastUser];
      if (userItem.kind !== "user") return;
      const text = userItem.text;
      const attachments = userItem.attachments ?? [];
      const sessionId = get().currentId;
      if (!sessionId) return;

      try {
        const conn = await ensureConnection();
        // Drop the stored user message and the reply after it; the prompt
        // below writes the message again exactly once.
        await gooseAction("sessionOps", "重试上一条", async () => {
          await conn.truncateLastUser?.(sessionId);
        });
        resolvePermissionsForSession(sessionId, {
          outcome: { outcome: "cancelled" },
        });
        patchActiveSession(sessionId, {
          items: items.slice(0, lastUser + 1),
          status: "streaming",
          notice: null,
          suggestion: null,
          permission: null,
        });
        const response = await promptWithWatchdog(
          conn,
          sessionId,
          promptContent(text, attachments),
        );
        if (get().currentId === sessionId) {
          if (get().status === "streaming") {
            await loadSessions(conn, sessionEpoch);
            set({ status: "ready" });
          }
          activeRunBySession.delete(sessionId);
          const notice = stopNotice(response);
          if (notice) set({ notice });
          await drainQueue(sessionId);
        void maybeSuggestQuestion(sessionId);
        }
      } catch (error) {
        patchActiveSession(sessionId, {
          status: "error",
          error: errorMessage(error),
        });
      }
    },

    async cancel() {
      if (get().readOnly) return;
      const sessionId = get().currentId;
      if (sessionId) {
        activeRunBySession.delete(sessionId);
        queuedBySession.delete(sessionId);
        runningSessions.delete(sessionId);
        syncQueued();
        syncRunning();
      }
      if (sessionId) {
        resolvePermissionsForSession(sessionId, {
          outcome: { outcome: "cancelled" },
        });
        cancelPendingElicitations(sessionId);
      }
      set({ status: "ready" });
      if (sessionId) notifyIdle(sessionId);
      if (sessionId && connection) {
        await connection.cancel(sessionId);
      }
    },

    answerPermission(optionId: string) {
      if (get().readOnly) return;
      const first = takeCurrentPermission();
      if (!first) return;
      const selected = first.request.options.some(
        (option) => option.optionId === optionId,
      );
      first.resolve(
        selected
          ? { outcome: { outcome: "selected", optionId } }
          : { outcome: { outcome: "cancelled" } },
      );
      syncPermissionState();
    },

    answerPermissionForSession(sessionId, optionId) {
      const index = pendingPermissions.findIndex(
        (pending) => pending.sessionId === sessionId,
      );
      if (index < 0) return false;
      const [first] = pendingPermissions.splice(index, 1);
      attentionItems = removeAttentionItem(attentionItems, first.attentionId);
      publishAttention();
      const selected = first.request.options.some(
        (option) => option.optionId === optionId,
      );
      first.resolve(
        selected
          ? { outcome: { outcome: "selected", optionId } }
          : { outcome: { outcome: "cancelled" } },
      );
      syncPermissionState();
      return true;
    },

    async dictationAvailability() {
      try {
        const conn = await ensureConnection();
        if (!conn.dictationConfig) {
          return { ready: false, message: "当前后端不支持语音输入" };
        }
        const provider =
          getDictationProvider() === "model" ? "model" : "openai";
        const config = await gooseOptional("dictation", null, () =>
          conn.dictationConfig!(),
        );
        if (!config) {
          return { ready: false, message: "当前后端不支持语音输入" };
        }
        if (config.providers[provider]?.configured) {
          return { ready: true, message: "" };
        }
        if (provider === "model") {
          return {
            ready: false,
            message: "当前聊天模型不接受音频输入；请切换到支持音频的模型",
          };
        }
        return {
          ready: false,
          message: "请先在 设置 → 聊天 中填写语音识别 API Key",
        };
      } catch (error) {
        return { ready: false, message: errorMessage(error) };
      }
    },

    async transcribeAudio(audio, mimeType) {
      const conn = await ensureConnection();
      if (!conn.transcribeDictation) {
        throw new Error("当前后端不支持语音输入");
      }
      const provider =
        getDictationProvider() === "model" ? "model" : "openai";
      return gooseAction("dictation", "语音输入", () =>
        conn.transcribeDictation!(audio, mimeType, provider),
      );
    },

    async checkSkillsLock() {
      if (get().readOnly) return [];
      try {
        const workspace = get().workspace;
        if (!workspace) return [];
        const lock = await loadSkillsLock(workspace);
        if (!lock) return [];
        const conn = await ensureConnection();
        if (!conn.listSkills) return [];
        // `null` fallback: a backend without the skills family must skip the
        // compare entirely. Comparing `[]` would report every locked skill as
        // missing and raise a drift notice on every connect.
        const skills = await gooseOptional<SkillEntry[] | null>(
          "skills",
          null,
          () => conn.listSkills!(workspace),
        );
        if (!skills) return [];
        const statuses = await compareSkillsLock(skills, lock);
        const drift = statuses.filter((status) => status.state !== "locked");
        if (drift.length > 0) {
          set({ notice: `技能锁有 ${drift.length} 处变更` });
        }
        return statuses;
      } catch {
        return [];
      }
    },

    async getDiagnostics(level) {      const sessionId = get().currentId;
      if (!sessionId) {
        throw new Error("请先选择会话");
      }
      const conn = await ensureConnection();
      if (!conn.getDiagnostics) {
        throw new Error("当前后端不支持诊断");
      }
      return gooseAction("diagnostics", "诊断", () =>
        conn.getDiagnostics!(sessionId, level),
      );
    },

    rejectPermission() {
      if (get().readOnly) return;
      const first = takeCurrentPermission();
      if (!first) return;
      const rejectOption = first.request.options.find(
        (option) =>
          option.kind === "reject_once" || option.kind === "reject_always",
      );
      first.resolve(
        rejectOption
          ? {
              outcome: {
                outcome: "selected",
                optionId: rejectOption.optionId,
              },
            }
          : { outcome: { outcome: "cancelled" } },
      );
      syncPermissionState();
    },

    async answerElicitation(content) {
      resolveElicitation("accept", content);
    },

    async declineElicitation() {
      resolveElicitation("decline");
    },

    async cancelElicitation() {
      resolveElicitation("cancel");
    },

    dismissOAuth() {
      set({ oauth: null });
    },

    markAttentionRead(id) {
      attentionItems = markAttentionItemRead(attentionItems, id);
      publishAttention();
    },

    markAllAttentionRead() {
      attentionItems = markAllAttentionItemsRead(attentionItems);
      publishAttention();
    },

    clearReadAttention() {
      attentionItems = removeReadAttentionItems(attentionItems);
      publishAttention();
    },

    dismissAttention(id) {
      const item = attentionItems.find((entry) => entry.id === id);
      if (!item || isTransientAttentionKind(item.kind)) return;
      attentionItems = removeAttentionItem(attentionItems, id);
      publishAttention();
    },

    async activateAttention(id) {
      const item = attentionItems.find((entry) => entry.id === id);
      if (!item) return;
      const session = get().sessions.find(
        (entry) => entry.sessionId === item.sessionId,
      );
      const cwd = session?.cwd;
      if (
        cwd &&
        normalizeWorkspacePath(cwd, get().workspaceScope) !== normalizeWorkspacePath(get().workspace, get().workspaceScope)
      ) {
        if (item.kind === "permission") {
          set({ notice: "该审批属于其他工作区，请先切换工作区" });
          return;
        }
        // `setWorkspace` is the *local* switcher: its own comment says every caller
        // hands it a local path, it disconnects the remote session first, and it then
        // persists under whatever scope is left — which is `local`. Feeding it a
        // remote `session.cwd` therefore wrote the remote path into `zoder.workspace`
        // (F-18). A remote session changes the workspace in memory only.
        if (get().workspaceScope === "remote") {
          await get().enterScope("remote", cwd);
        } else {
          await get().setWorkspace(cwd);
        }
      }
      await get().openSession(item.sessionId);
      if (!isTransientAttentionKind(item.kind)) {
        attentionItems = markAttentionItemRead(attentionItems, id);
        publishAttention();
      }
    },

    async setMode(modeId: string) {
      const sessionId = get().currentId;
      if (sessionId && connection) {
        await connection.setMode(sessionId, modeId);
        const modes = get().modes as {
          currentModeId?: string;
        } | null;
        if (modes) {
          set({ modes: { ...modes, currentModeId: modeId } });
        }
      }
    },

    async setProvider(providerId: string) {
      const sessionId = get().currentId;
      if (!sessionId || !connection) return;
      try {
        const response = await connection.setConfigOption(
          sessionId,
          "provider",
          providerId,
        );
        const options = configOptionsFrom(response);
        const nextOptions =
          options ??
          withConfigValue(get().configOptions, "provider", providerId);
        set({
          configOptions: nextOptions,
          usage: null,
          contextReport: null,
        });
        saveLastProvider(providerId);

        const savedModel = loadLastModel(providerId);
        if (
          savedModel &&
          modelAvailable(nextOptions, savedModel) &&
          configValue(nextOptions, "model") !== savedModel
        ) {
          try {
            const modelResponse = await connection.setConfigOption(
              sessionId,
              "model",
              savedModel,
            );
            set({
              configOptions:
                configOptionsFrom(modelResponse) ??
                withConfigValue(get().configOptions, "model", savedModel),
            });
          } catch {
            // Ignore a stale saved model; the provider switch stands.
          }
        }
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async setModel(modelId: string) {
      const sessionId = get().currentId;
      if (!sessionId || !connection) return;
      try {
        const response = await connection.setConfigOption(
          sessionId,
          "model",
          modelId,
        );
        const options = configOptionsFrom(response);
        set({
          configOptions:
            options ?? withConfigValue(get().configOptions, "model", modelId),
          usage: null,
          contextReport: null,
        });
        const providerId = configValue(get().configOptions, "provider");
        if (providerId) saveLastModel(providerId, modelId);
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async setThinkingEffort(value: string) {
      const sessionId = get().currentId;
      if (!sessionId || !connection) return;
      try {
        const response = await connection.setConfigOption(
          sessionId,
          "thinking_effort",
          value,
        );
        const options = configOptionsFrom(response);
        set({
          configOptions:
            options ??
            withConfigValue(get().configOptions, "thinking_effort", value),
        });
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },
  };
}

export function branchParentId(session: SessionInfo): string | undefined {
  const parent = session._meta?.parentSessionId;
  return typeof parent === "string" && parent ? parent : undefined;
}

export function nextBranchName(
  sourceTitle: string,
  sessions: SessionInfo[],
  sourceId: string,
  forkedId: string,
): string {
  const prefix = `${sourceTitle} · 分支 `;
  const used = new Set(
    sessions
      .filter(
        (session) =>
          session.sessionId !== forkedId &&
          branchParentId(session) === sourceId,
      )
      .map((session) => session.title ?? "")
      .filter((title) => title.startsWith(prefix))
      .map((title) => Number(title.slice(prefix.length)))
      .filter((number) => Number.isInteger(number) && number > 0),
  );
  let branchNumber = 1;
  while (used.has(branchNumber)) branchNumber += 1;
  return `${prefix}${branchNumber}`;
}

export function createAppStore(
  connectionFactory: () => Promise<AcpConnection>,
  bootstrap: Bootstrap | (() => Promise<Bootstrap>),
) {
  const provider =
    typeof bootstrap === "function" ? bootstrap : async () => bootstrap;
  return create<AppState>()((set, get) =>
    createState(set, get, connectionFactory, provider),
  );
}

export const useAppStore = create<AppState>()((set, get) =>
  createState(
    set,
    get,
    async () => {
      const boot = await resolveBootstrap();
      // Empty is a real backend state, not a crash: `usableAcpUrl` turns it into
      // the sentence the banner shows (F-3).
      return connectAcp({
        acpUrl: usableAcpUrl(boot.acpUrl),
        token: boot.token,
      });
    },
    resolveBootstrap,
  ),
);

const trackSkillUsage = createSkillUsageTracker();

useAppStore.subscribe((state, previous) => {
  if (state.items === previous.items) return;
  trackSkillUsage(state.items);
});
