import type { PromptAttachment } from "./attachments";
import { createVersionedStorage } from "./settings/schema";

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

function parseQueued(
  value: unknown,
): Record<string, QueuedMessage[]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const queue: Record<string, QueuedMessage[]> = {};
  for (const [sessionId, messages] of Object.entries(value)) {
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
    if (restored.length > 0) queue[sessionId] = restored;
  }
  return queue;
}

const storage = createVersionedStorage({
  key: STORAGE_KEY,
  version: 1,
  empty: () => ({}),
  parse: parseQueued,
});

export function loadQueued(): Map<string, QueuedMessage[]> {
  return new Map(Object.entries(storage.load()));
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
  storage.save(serialized);
}
