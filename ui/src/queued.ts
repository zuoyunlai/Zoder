import type { PromptAttachment } from "./attachments";

const STORAGE_KEY = "zoder.queued";
const MAX_TOTAL_CHARS = 1_000_000;
const MAX_MESSAGES = 200;

export interface QueuedMessage {
  text: string;
  attachments: PromptAttachment[];
}

function isAttachment(value: unknown): value is PromptAttachment {
  if (!value || typeof value !== "object") return false;
  const attachment = value as Record<string, unknown>;
  return (
    typeof attachment.id === "string" &&
    typeof attachment.name === "string" &&
    (attachment.kind === "image" || attachment.kind === "text") &&
    typeof attachment.mimeType === "string" &&
    typeof attachment.size === "number" &&
    (attachment.dataUrl === undefined || typeof attachment.dataUrl === "string") &&
    (attachment.text === undefined || typeof attachment.text === "string")
  );
}

export function loadQueued(): Map<string, QueuedMessage[]> {
  const queue = new Map<string, QueuedMessage[]>();
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "{}",
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return queue;
    }
    for (const [sessionId, messages] of Object.entries(parsed)) {
      if (!Array.isArray(messages)) continue;
      const restored: QueuedMessage[] = [];
      for (const message of messages) {
        if (!message || typeof message !== "object") continue;
        const raw = message as Record<string, unknown>;
        if (typeof raw.text !== "string") continue;
        const attachments = Array.isArray(raw.attachments)
          ? raw.attachments.filter(isAttachment)
          : [];
        if (!raw.text.trim() && attachments.length === 0) continue;
        restored.push({ text: raw.text, attachments });
        if (restored.length >= MAX_MESSAGES) break;
      }
      if (restored.length > 0) queue.set(sessionId, restored);
    }
  } catch {
    return new Map();
  }
  return queue;
}

export function saveQueued(queue: Map<string, QueuedMessage[]>) {
  const serialized: Record<string, QueuedMessage[]> = {};
  let total = 0;
  let count = 0;
  for (const [sessionId, messages] of queue) {
    if (messages.length === 0) continue;
    const kept: QueuedMessage[] = [];
    for (const message of messages) {
      const attachments = message.attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        kind: attachment.kind,
        mimeType: attachment.mimeType,
        size: attachment.size,
        ...(attachment.dataUrl ? { dataUrl: attachment.dataUrl } : {}),
        ...(attachment.text ? { text: attachment.text } : {}),
      }));
      const size =
        message.text.length +
        attachments.reduce(
          (sum, attachment) =>
            sum + (attachment.dataUrl?.length ?? 0) + (attachment.text?.length ?? 0),
          0,
        );
      if (total + size > MAX_TOTAL_CHARS || count >= MAX_MESSAGES) break;
      kept.push({ text: message.text, attachments });
      total += size;
      count += 1;
    }
    if (kept.length > 0) serialized[sessionId] = kept;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    // Queue persistence is best-effort when storage is unavailable or full.
  }
}
