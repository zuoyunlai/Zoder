import type { SubagentProgress } from "../acp/transcript";
import { createVersionedStorage } from "../settings/schema";
import { translate } from "../i18n";

export type AttentionKind = "permission" | "elicitation" | "done" | "error";

export interface AttentionItem {
  id: string;
  sessionId: string;
  kind: AttentionKind;
  title: string;
  summary: string;
  createdAt: number;
  read: boolean;
  /** Backend that produced this item (P0 T008); absent on legacy persisted items. */
  backendId?: string;
  /** Zoder thread id once the UI binds through thread_store (P0 T008). */
  threadId?: string;
}

export const ATTENTION_STORAGE_KEY = "zoder.attention";
export const MAX_ATTENTION_ITEMS = 100;

const KINDS: AttentionKind[] = [
  "permission",
  "elicitation",
  "done",
  "error",
];

export function isTransientAttentionKind(kind: AttentionKind): boolean {
  return kind === "permission" || kind === "elicitation";
}

export function subagentAttentionItem(
  sessionId: string,
  toolCallId: string,
  progress: SubagentProgress,
  summary: string,
  createdAt: number,
): AttentionItem | null {
  if (progress.state !== "complete" || progress.total === 0) return null;
  if (progress.completed === 0 && progress.failed === 0) return null;
  const failed = progress.failed > 0;
  return {
    id: `subagent-${sessionId}-${toolCallId}-${failed ? "failed" : "done"}`,
    sessionId,
    kind: failed ? "error" : "done",
    title: failed
      ? translate("子代理有 {count} 个任务失败", { count: progress.failed })
      : translate("子代理已完成"),
    summary,
    createdAt,
    read: false,
  };
}

export function pruneAttentionItems(
  items: AttentionItem[],
): AttentionItem[] {
  const persistent = items.filter(
    (item) => !isTransientAttentionKind(item.kind),
  );
  if (persistent.length <= MAX_ATTENTION_ITEMS) return items;

  const unread = persistent.filter((item) => !item.read);
  const read = persistent
    .filter((item) => item.read)
    .sort((left, right) => right.createdAt - left.createdAt);
  const keepRead = read.slice(
    0,
    Math.max(0, MAX_ATTENTION_ITEMS - unread.length),
  );
  const keepIds = new Set(
    [
      ...items.filter((item) => isTransientAttentionKind(item.kind)),
      ...unread,
      ...keepRead,
    ].map((item) => item.id),
  );
  return items.filter((item) => keepIds.has(item.id));
}

export function addAttentionItem(
  items: AttentionItem[],
  item: AttentionItem,
): AttentionItem[] {
  const withoutSameId = items.filter((existing) => existing.id !== item.id);
  if (isTransientAttentionKind(item.kind)) {
    return pruneAttentionItems([item, ...withoutSameId]);
  }
  return pruneAttentionItems([
    item,
    ...withoutSameId.filter(
      (existing) =>
        !(
          existing.sessionId === item.sessionId &&
          existing.backendId === item.backendId &&
          existing.kind === item.kind &&
          !existing.read
        ),
    ),
  ]);
}

export function markAttentionRead(
  items: AttentionItem[],
  id: string,
): AttentionItem[] {
  return items.map((item) =>
    item.id === id ? { ...item, read: true } : item,
  );
}

export function markAllAttentionRead(items: AttentionItem[]): AttentionItem[] {
  return items.map((item) =>
    item.read || isTransientAttentionKind(item.kind)
      ? item
      : { ...item, read: true },
  );
}

export function attentionTitleKey(kind: AttentionKind): string {
  if (kind === "permission") return "工具调用";
  if (kind === "elicitation") return "需要补充信息";
  if (kind === "error") return "会话出错";
  return "会话已完成";
}

export function removeAttentionItem(
  items: AttentionItem[],
  id: string,
): AttentionItem[] {
  return items.filter((item) => item.id !== id);
}

export function removeReadAttentionItems(
  items: AttentionItem[],
): AttentionItem[] {
  return items.filter((item) => !item.read);
}

export function removeAttentionForSession(
  items: AttentionItem[],
  sessionId: string,
  kind?: AttentionKind,
  backendId?: string,
): AttentionItem[] {
  return items.filter(
    (item) =>
      item.sessionId !== sessionId ||
      (kind !== undefined && item.kind !== kind) ||
      (backendId !== undefined && item.backendId !== backendId),
  );
}

export function permissionAttentionForSession(
  items: AttentionItem[],
  sessionId: string,
): AttentionItem | undefined {
  return items.find(
    (item) => item.sessionId === sessionId && item.kind === "permission",
  );
}

export function unreadAttentionCount(items: AttentionItem[]): number {
  return items.filter((item) => !item.read).length;
}

export function attentionKindsBySession(
  items: AttentionItem[],
  backendId?: string,
): Record<string, AttentionKind[]> {
  const grouped: Record<string, AttentionKind[]> = {};
  for (const item of items) {
    if (item.read) continue;
    if (
      backendId &&
      item.backendId !== undefined &&
      item.backendId !== backendId
    ) {
      continue;
    }
    const kinds = (grouped[item.sessionId] ??= []);
    if (!kinds.includes(item.kind)) kinds.push(item.kind);
  }
  return grouped;
}

function defaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isAttentionKind(value: unknown): value is AttentionKind {
  return typeof value === "string" && KINDS.includes(value as AttentionKind);
}

function parseAttentionItem(value: unknown): AttentionItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id) return null;
  if (typeof raw.sessionId !== "string" || !raw.sessionId) return null;
  if (typeof raw.title !== "string") return null;
  if (typeof raw.summary !== "string") return null;
  if (!isAttentionKind(raw.kind) || isTransientAttentionKind(raw.kind)) {
    return null;
  }
  if (typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt)) {
    return null;
  }
  if (typeof raw.read !== "boolean") return null;
  return {
    id: raw.id,
    sessionId: raw.sessionId,
    kind: raw.kind,
    title: raw.title,
    summary: raw.summary,
    createdAt: raw.createdAt,
    read: raw.read,
    ...(typeof raw.backendId === "string" && raw.backendId
      ? { backendId: raw.backendId }
      : {}),
    ...(typeof raw.threadId === "string" && raw.threadId
      ? { threadId: raw.threadId }
      : {}),
  };
}

function parseAttentionItems(value: unknown): AttentionItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    const item = parseAttentionItem(entry);
    return item ? [item] : [];
  });
}

function attentionStorage(
  storage: Partial<Pick<Storage, "getItem" | "setItem">>,
) {
  return createVersionedStorage<AttentionItem[]>({
    key: ATTENTION_STORAGE_KEY,
    version: 1,
    storage,
    empty: () => [],
    parse: parseAttentionItems,
  });
}

export function loadAttentionItems(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): AttentionItem[] {
  if (!storage) return [];
  try {
    return pruneAttentionItems(attentionStorage(storage).load());
  } catch {
    return [];
  }
}

export function saveAttentionItems(
  items: AttentionItem[],
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const persisted = pruneAttentionItems(
      items.filter((item) => !isTransientAttentionKind(item.kind)),
    );
    attentionStorage(storage).save(persisted);
  } catch {
    // Persistence is best-effort; the in-memory list still works.
  }
}
