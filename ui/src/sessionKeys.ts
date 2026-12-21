import { BUNDLED_BACKEND_ID } from "./workspace";

/**
 * Keys local per-session metadata by backend only for external backends so
 * colliding session ids never share drafts/seeds/pins while bundled data keeps
 * its existing bare-key compatibility.
 */
export function scopedSessionKey(
  sessionId: string,
  backendId?: string,
): string {
  return backendId && backendId !== BUNDLED_BACKEND_ID
    ? `${backendId}:${sessionId}`
    : sessionId;
}

export function splitScopedSessionKey(key: string): {
  sessionId: string;
  backendId?: string;
} {
  const index = key.indexOf(":");
  if (index > 0 && index < key.length - 1) {
    return { backendId: key.slice(0, index), sessionId: key.slice(index + 1) };
  }
  return { sessionId: key };
}
