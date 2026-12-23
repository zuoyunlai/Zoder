import type { RequestPermissionResponse, SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import {
  applyNativeSubagent,
  applyUpdate,
  subagentEvent,
  subagentEventFromPayload,
  type TranscriptItem,
} from "../acp/transcript";
import { localizeEngineNotice } from "../engineNotices";
import { publishLocalEvent } from "../localEvents";
import { parseOAuthUrl } from "../mcpAuth";
import { transcriptArchiveContent, writeTranscriptArchive } from "../transcripts";
import { addSessionUsage, mergeBackendUsage, type WireUsage } from "../usage";
import { saveBackendModels } from "../backendModels";
import { subagentAttentionItem, type AttentionItem } from "./attention";
import { saveSnapshot, takeSnapshot, type SessionSnapshot } from "./sessionSnapshots";
import type {
  ActiveSessionPatch,
  GetState,
  SetState,
} from "./store";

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

export interface ConnectionNotificationDeps {
  get: GetState;
  set: SetState;
  uniqueId: (prefix: string) => string;
  openReplayCaptures: Map<string, TranscriptItem[]>;
  replayCaptures: Map<string, TranscriptItem[]>;
  lastActivityBySession: Map<string, number>;
  pendingCheckpoints: Set<string>;
  racedCheckpoints: Set<string>;
  pendingSteerMessages: Set<string>;
  activeRunBySession: Map<string, string>;
  failedSessions: Set<string>;
  runningSessions: Set<string>;
  sessionSnapshots: Map<string, SessionSnapshot>;
  /** Maps an ACP session id to its Zoder thread id for transcript snapshots (P0 T007). */
  threadIdFor?: (sessionId: string, backendId?: string) => string;
  syncRunning: () => void;
  notifyIdle: (sessionId: string, backendId?: string) => void;
  resolvePermissionsForSession: (
    sessionId: string,
    response: RequestPermissionResponse,
    backendId?: string,
  ) => void;
  patchActiveSession: (
    sessionId: string | null,
    patch: ActiveSessionPatch,
    backendId?: string,
  ) => void;
  sessionLabel: (sessionId: string, backendId?: string) => string;
  addAttention: (item: AttentionItem) => void;
  /** Notifies orchestration that a session turn ended (FR-014). */
  onTurnEnded?: (sessionId: string, failed: boolean) => void;
  /** Backend that owns this connection, for per-backend usage aggregation. */
  backendId?: string;
  /** Scopes runtime-only maps by backend so equal session ids never collide. */
  runtimeKey?: (sessionId: string) => string;
  /** True while this connection's backend is the one shown in the UI. */
  isActiveBackend?: () => boolean;
  /** False once this connection was discarded or replaced in the pool. */
  isCurrentConnection?: () => boolean;
}

export function registerConnectionNotifications(
  conn: AcpConnection,
  deps: ConnectionNotificationDeps,
): void {
  const {
    get,
    set,
    uniqueId,
    openReplayCaptures,
    replayCaptures,
    lastActivityBySession,
    pendingCheckpoints,
    racedCheckpoints,
    pendingSteerMessages,
    activeRunBySession,
    failedSessions,
    runningSessions,
    sessionSnapshots,
    threadIdFor = (sessionId: string) => sessionId,
    syncRunning,
    notifyIdle,
    resolvePermissionsForSession,
    patchActiveSession,
    sessionLabel,
    addAttention,
    onTurnEnded,
    backendId: connectionBackendId = "bundled",
    runtimeKey,
    isActiveBackend = () => true,
    isCurrentConnection = () => true,
  } = deps;
  const resolveThreadId = (sessionId: string) =>
    threadIdFor(sessionId, connectionBackendId);
  const sessionKey = (sessionId: string) =>
    runtimeKey ? runtimeKey(sessionId) : `${connectionBackendId}:${sessionId}`;

  conn.onSessionUpdate((notification: SessionNotification) => {
    if (!isCurrentConnection()) return;
    if (
      !notification ||
      typeof notification.sessionId !== "string" ||
      !notification.update ||
      typeof notification.update !== "object"
    ) {
      return;
    }
    const notificationKey = sessionKey(notification.sessionId);
    const openReplay = openReplayCaptures.get(notificationKey);
    if (
      openReplay &&
      !OPEN_REPLAY_LIVE_UPDATES.has(notification.update.sessionUpdate)
    ) {
      openReplayCaptures.set(
        notificationKey,
        applyUpdate(openReplay, notification, {
          forceNewUserMessage: false,
        }),
      );
      return;
    }
    const capture = replayCaptures.get(notificationKey);
    if (capture) {
      replayCaptures.set(
        notificationKey,
        applyUpdate(capture, notification, {
          forceNewUserMessage: false,
        }),
      );
      return;
    }
    lastActivityBySession.set(notificationKey, Date.now());
    const activeSideChat = isActiveBackend() ? get().sideChat : null;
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
            resolvePermissionsForSession(
              notification.sessionId,
              { outcome: { outcome: "cancelled" } },
              connectionBackendId,
            );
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
          sessionLabel(notification.sessionId, connectionBackendId),
          Date.now(),
        );
        if (item) {
          addAttention({
            ...item,
            backendId: connectionBackendId,
            threadId: resolveThreadId(notification.sessionId),
          });
        }
      }
    }
    if (notification.update.sessionUpdate === "tool_call") {
      if (
        pendingCheckpoints.has(notificationKey) &&
        toolMayWrite(notification.update.kind)
      ) {
        racedCheckpoints.add(notificationKey);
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
        const key = notificationKey;
        if (typeof runId === "string" && runId) {
          const started = !activeRunBySession.has(key);
          failedSessions.delete(key);
          activeRunBySession.set(key, runId);
          runningSessions.add(key);
          syncRunning();
          if (started) {
            publishLocalEvent("turn.start", sessionId, { runId });
          }
        } else {
          const hadActiveRun = activeRunBySession.has(key);
          const failed = failedSessions.delete(key);
          if (hadActiveRun) {
            publishLocalEvent("turn.end", sessionId, { failed });
            onTurnEnded?.(sessionId, failed);
          }
          activeRunBySession.delete(key);
          runningSessions.delete(key);
          syncRunning();
          notifyIdle(sessionId, connectionBackendId);
          resolvePermissionsForSession(
            sessionId,
            { outcome: { outcome: "cancelled" } },
            connectionBackendId,
          );
          if (
            hadActiveRun &&
            !failed &&
            (!isActiveBackend() || sessionId !== get().currentId)
          ) {
            addAttention({
              id: uniqueId("attention"),
              sessionId,
              kind: "done",
              title: "",
              summary: sessionLabel(sessionId, connectionBackendId),
              createdAt: Date.now(),
              read: false,
              backendId: connectionBackendId,
              threadId: resolveThreadId(sessionId),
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
    if (
      !isActiveBackend() ||
      notification.sessionId !== get().currentId
    ) {
      // A background turn keeps streaming into its snapshot, never into
      // the open view.
      const snapshot = takeSnapshot(
        sessionSnapshots,
        resolveThreadId(notification.sessionId),
      );
      const items = applyUpdate(snapshot?.items ?? [], notification, {
        forceNewUserMessage:
          notification.update.sessionUpdate === "user_message_chunk" &&
          typeof notification.update.messageId === "string" &&
          pendingSteerMessages.delete(notification.update.messageId),
      });
      if (snapshot && items === snapshot.items) return;
      if (!snapshot && items.length === 0) return;
      saveSnapshot(sessionSnapshots, resolveThreadId(notification.sessionId), {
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
      saveBackendModels(connectionBackendId, notification.update.configOptions);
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
    if (!isCurrentConnection()) return;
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
      const activeBackend = isActiveBackend();
      const messageId =
        typeof update.messageId === "string" ? update.messageId : null;
      const previousCompactions = activeBackend
        ? get().usageBySession[sessionId]?.session.compactions ?? 0
        : 0;
      set((state) => ({
        ...(activeBackend
          ? {
              usageBySession: {
                ...state.usageBySession,
                [sessionId]: addSessionUsage(
                  state.usageBySession[sessionId],
                  usage,
                ),
              },
            }
          : {}),
        usageByBackend: {
          ...state.usageByBackend,
          [connectionBackendId]: mergeBackendUsage(
            state.usageByBackend?.[connectionBackendId],
            usage,
          ),
        },
      }));
      if (messageId) {
        patchActiveSession(
          sessionId,
          (state) => ({
            items: state.items.map((item) =>
              item.kind === "assistant" && item.messageId === messageId
                ? { ...item, usage }
                : item,
            ),
          }),
          connectionBackendId,
        );
      }
      const compactions = activeBackend
        ? get().usageBySession[sessionId]?.session.compactions ?? 0
        : 0;
      if (
        activeBackend &&
        compactions > previousCompactions &&
        sessionId === get().currentId
      ) {
        const items = get().items;
        if (items.length > 0) {
          void writeTranscriptArchive(
            sessionId,
            transcriptArchiveContent(sessionId, items),
            connectionBackendId,
          );
        }
        patchActiveSession(
          sessionId,
          (state) => ({
            items: [
              ...state.items,
              {
                kind: "notice",
                id: uniqueId("notice"),
                text: "上下文已压缩",
              },
            ],
          }),
          connectionBackendId,
        );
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
            sessionLabel(custom.sessionId, connectionBackendId),
            Date.now(),
          );
          if (item) {
            addAttention({
              ...item,
              backendId: connectionBackendId,
              threadId: resolveThreadId(custom.sessionId),
            });
          }
        }
        patchActiveSession(
          custom.sessionId,
          (state) => ({
            items: applyNativeSubagent(state.items, toolCallId, event),
          }),
          connectionBackendId,
        );
      }
      return;
    }
    if (
      update?.sessionUpdate === "status_message" &&
      update.status?.message
    ) {
      const message = update.status.message;
      const notice = localizeEngineNotice(message);
      const targetSession =
        typeof custom.sessionId === "string" && custom.sessionId
          ? custom.sessionId
          : null;
      const isForeground =
        isActiveBackend() &&
        (targetSession === null || targetSession === get().currentId);
      if (!isForeground) {
        if (!targetSession) return;
        const threadId = resolveThreadId(targetSession);
        const snapshot = takeSnapshot(sessionSnapshots, threadId);
        saveSnapshot(sessionSnapshots, threadId, {
          items: snapshot?.items ?? [],
          status: snapshot?.status ?? "ready",
          usage: snapshot?.usage ?? null,
          notice,
          suggestion: snapshot?.suggestion ?? null,
          permission: snapshot?.permission ?? null,
        });
        return;
      }
      const oauthUrl = parseOAuthUrl(message);
      set(
        oauthUrl
          ? { notice, oauth: { url: oauthUrl } }
          : { notice },
      );
    }
  });
}
