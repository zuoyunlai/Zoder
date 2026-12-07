import { invoke, isTauri } from "@tauri-apps/api/core";

export type LocalEventKind =
  | "turn.start"
  | "turn.end"
  | "tool.start"
  | "tool.end"
  | "error";

export function publishLocalEvent(
  kind: LocalEventKind,
  sessionId: string | null,
  data?: Record<string, unknown>,
): void {
  if (!isTauri()) return;
  void invoke("local_control_publish", {
    sessionId,
    kind,
    data: data ?? null,
  }).catch(() => {
    // Local control is optional; publishing must never disturb the chat.
  });
}
