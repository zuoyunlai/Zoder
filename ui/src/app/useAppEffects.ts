import { useEffect, useRef } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { dispatchLocalControl, LocalControlError } from "../localControl";
import { logError } from "../log";
import { applyFontSize, type FontSize } from "../preferences";
import { remoteStatus } from "../remoteAdmin";
import { REMOTE_CHANGED_EVENT, type RemoteStatusView } from "../remoteStatus";
import {
  attentionTitleKey,
  type AttentionItem,
} from "../state/attention";
import { useAppStore, type BackendStatus } from "../state/store";
import { applyThemeMode, loadThemeMode } from "../theme/mode";

export function useLocalControlListener(): void {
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
}

export function useWindowTitle(
  currentId: string | null,
  currentTitle: string,
): void {
  useEffect(() => {
    if (!isTauri()) return;
    void invoke("set_window_title", {
      title: currentId ? `${currentTitle} — Zoder` : "Zoder",
    }).catch((error) => logError("set-window-title", error));
  }, [currentId, currentTitle]);
}

export function useTurnDoneNotification(
  status: string,
  currentTitle: string,
): void {
  const t = useT();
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
}

export function useAttentionNotifications(attention: AttentionItem[]): void {
  const t = useT();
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
  }, [attention, t]);
}

export function useFontSizeSync(fontSize: FontSize): void {
  useEffect(() => {
    applyFontSize(fontSize);
  }, [fontSize]);
}

export function useThemeSync(): void {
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
}

// External backend status (FR-015): the initial read seeds the banner, and
// every runtime change arrives on `backend://changed`. `applyBackendStatus`
// resets the store when a new generation means the runtime was replaced.
export function useBackendStatusEvents(): void {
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
}

// Remote workspace connection state (FR-002, FR-005). The initial read seeds the
// banner for a session that predates this window, and the connection transitions
// arrive on `remote://changed` — not every change, as the fallback read below
// explains. `applyRemoteStatus` is what hands the scope over to the
// remote directory and back again, so this effect stays a transport.
//
// Gated on the feature flag: with `RemoteWorkspace` off the app must not issue
// any ssh-related call at all (FR-009 / NFR-007 / AC-009).
export function useRemoteStatusEvents(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !isTauri()) return;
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
  }, [enabled]);
}
