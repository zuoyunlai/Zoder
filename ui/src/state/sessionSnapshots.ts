import type { TranscriptItem } from "../acp/transcript";
import type { AppState, ConnectionStatus, Usage } from "./store";

/**
 * The part of a session's transcript view that is cheap to keep around when
 * the user switches away from it. `status` and `permission` are carried for
 * diagnostics only: the store re-derives both from live state on entry.
 */
export interface SessionSnapshot {
  items: TranscriptItem[];
  status: ConnectionStatus;
  usage: Usage | null;
  notice: string | null;
  suggestion: string | null;
  permission: AppState["permission"];
}

/** How many background sessions keep a transcript view. */
export const MAX_SNAPSHOTS = 8;

/**
 * Stores `snapshot` for `id`, refreshing its recency, and drops the
 * least-recently-saved entry once the cache exceeds {@link MAX_SNAPSHOTS}.
 */
export function saveSnapshot(
  map: Map<string, SessionSnapshot>,
  id: string,
  snapshot: SessionSnapshot,
): void {
  map.delete(id);
  map.set(id, snapshot);
  while (map.size > MAX_SNAPSHOTS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Reads the snapshot for `id` without removing it: background notifications
 * keep merging into the same entry, so a destructive take would lose them.
 */
export function takeSnapshot(
  map: Map<string, SessionSnapshot>,
  id: string,
): SessionSnapshot | undefined {
  return map.get(id);
}
