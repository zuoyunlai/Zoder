/**
 * Stable Zoder thread identity for an ACP session (P0 T007/T008).
 *
 * The thread id is owned by Zoder and derived from `(backendId, acpSessionId)`
 * until the thread store hands out its own ids in P1. It is valid for the Rust
 * `thread_store` id rule (ASCII alphanumeric plus `. _ -`, length 1–64) and is
 * deterministic across reloads so attribution survives a reconnect.
 */

function fnv1a64(value: string): string {
  // Two 32-bit lanes keep the hash exact without BigInt.
  let high = 0x811c9dc5;
  let low = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    high ^= code & 0xff;
    high = Math.imul(high, 0x01000193) >>> 0;
    low ^= (code >>> 8) ^ (code & 0xff);
    low = Math.imul(low, 0x01000193) >>> 0;
  }
  return `${high.toString(16).padStart(8, "0")}${low.toString(16).padStart(8, "0")}`;
}

export function threadIdForSession(
  backendId: string,
  sessionId: string,
): string {
  return `t-${fnv1a64(`${backendId}\u0000${sessionId}`)}`;
}

export function isThreadId(value: string): boolean {
  return /^[A-Za-z0-9._-]{1,64}$/.test(value);
}

/** Pre-allocates a Zoder-owned thread id before session/new (FR-002). */
export function newThreadId(): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 24)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `t-${random}`;
}
