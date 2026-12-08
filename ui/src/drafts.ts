import { invoke, isTauri } from "@tauri-apps/api/core";
import type { PromptAttachment } from "./attachments";
import { logWarn } from "./log";
import { createVersionedStorage } from "./settings/schema";

const STORAGE_KEY = "zoder.drafts";
const MAX_DRAFTS = 200;
const MAX_TOTAL_CHARS = 200_000;

function parseDrafts(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const drafts: Record<string, string> = {};
  for (const [sessionId, text] of Object.entries(value)) {
    if (typeof text === "string") drafts[sessionId] = text;
  }
  return drafts;
}

const storage = createVersionedStorage({
  key: STORAGE_KEY,
  version: 1,
  empty: () => ({}),
  parse: parseDrafts,
});

export function loadDrafts(): Record<string, string> {
  return storage.load();
}

export function saveDrafts(drafts: Record<string, string>): {
  dropped: number;
} {
  const entries: Array<[string, string]> = [];
  let total = 0;
  let dropped = 0;
  for (const [sessionId, text] of Object.entries(drafts)) {
    if (!text.trim()) continue;
    if (total + text.length > MAX_TOTAL_CHARS) {
      dropped += 1;
      continue;
    }
    entries.push([sessionId, text]);
    total += text.length;
  }
  const kept = entries.slice(-MAX_DRAFTS);
  dropped += entries.length - kept.length;
  storage.save(Object.fromEntries(kept));
  return { dropped };
}

export interface RemoteDraft {
  sessionId: string;
  text: string;
  seq: number;
  updatedAt: number;
  attachments?: PromptAttachment[];
}

export interface DraftSaveResult {
  accepted: boolean;
  entry: RemoteDraft;
}

export interface DraftSnapshot {
  drafts: Record<string, string>;
  attachments: Record<string, PromptAttachment[]>;
}

export interface AdoptedDraft {
  text: string;
  attachments: PromptAttachment[];
}

const synced = new Map<string, string>();
const syncedAttachments = new Map<string, string>();
let seqCounter = 0;

function nextSeq(): number {
  seqCounter = Math.max(Date.now() * 1000, seqCounter + 1);
  return seqCounter;
}

function attachmentSignature(items: PromptAttachment[] | undefined): string {
  return JSON.stringify(items ?? []);
}

async function pushDraft(
  sessionId: string,
  text: string,
  attachments: PromptAttachment[],
  onError?: (message: string) => void,
): Promise<DraftSaveResult | null> {
  try {
    const result = await invoke<DraftSaveResult>("draft_set", {
      sessionId,
      text,
      seq: nextSeq(),
      attachments,
    });
    synced.set(sessionId, result.accepted ? text : result.entry.text);
    syncedAttachments.set(
      sessionId,
      attachmentSignature(
        result.accepted ? attachments : result.entry.attachments,
      ),
    );
    return result;
  } catch (error) {
    logWarn("drafts", error);
    onError?.(error instanceof Error ? error.message : String(error));
    return null;
  }
}

async function deleteDraft(sessionId: string): Promise<void> {
  try {
    await invoke("draft_delete", { sessionId });
    synced.delete(sessionId);
    syncedAttachments.delete(sessionId);
  } catch (error) {
    logWarn("drafts", error);
  }
}

export async function hydrateDrafts(): Promise<DraftSnapshot> {
  const local = loadDrafts();
  if (!isTauri()) return { drafts: local, attachments: {} };
  try {
    const remote = await invoke<RemoteDraft[]>("draft_list");
    const drafts: Record<string, string> = { ...local };
    const attachments: Record<string, PromptAttachment[]> = {};
    const remoteIds = new Set<string>();
    for (const draft of remote) {
      remoteIds.add(draft.sessionId);
      drafts[draft.sessionId] = draft.text;
      attachments[draft.sessionId] = draft.attachments ?? [];
      synced.set(draft.sessionId, draft.text);
      syncedAttachments.set(
        draft.sessionId,
        attachmentSignature(draft.attachments),
      );
    }
    for (const [sessionId, text] of Object.entries(local)) {
      if (!remoteIds.has(sessionId) && text.trim()) {
        void pushDraft(sessionId, text, []);
      }
    }
    saveDrafts(drafts);
    return { drafts, attachments };
  } catch (error) {
    logWarn("drafts", error);
    return { drafts: local, attachments: {} };
  }
}

export async function flushRemoteDrafts(
  snapshot: DraftSnapshot,
  onError?: (message: string) => void,
): Promise<Record<string, AdoptedDraft>> {
  const adopted: Record<string, AdoptedDraft> = {};
  if (!isTauri()) return adopted;
  const sessionIds = new Set([
    ...Object.keys(snapshot.drafts),
    ...Object.keys(snapshot.attachments),
  ]);
  for (const sessionId of sessionIds) {
    const text = snapshot.drafts[sessionId] ?? "";
    const attachments = snapshot.attachments[sessionId] ?? [];
    const textChanged = synced.get(sessionId) !== text;
    const attachmentsChanged =
      syncedAttachments.get(sessionId) !== attachmentSignature(attachments);
    if (!textChanged && !attachmentsChanged) continue;
    if (!text.trim() && attachments.length === 0) {
      if (synced.has(sessionId) || syncedAttachments.has(sessionId)) {
        await deleteDraft(sessionId);
      }
      continue;
    }
    const result = await pushDraft(sessionId, text, attachments, onError);
    if (result && !result.accepted) {
      adopted[sessionId] = {
        text: result.entry.text,
        attachments: result.entry.attachments ?? [],
      };
    }
  }
  return adopted;
}

let saveTimer: number | undefined;
let pendingSnapshot: DraftSnapshot | null = null;

export interface DraftSyncHandlers {
  onAdopt?: (adopted: Record<string, AdoptedDraft>) => void;
  onError?: (message: string) => void;
}

export function scheduleRemoteDraftSave(
  snapshot: DraftSnapshot,
  handlers: DraftSyncHandlers = {},
): void {
  if (!isTauri()) return;
  pendingSnapshot = snapshot;
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = undefined;
    const pending = pendingSnapshot;
    pendingSnapshot = null;
    if (!pending) return;
    void flushRemoteDrafts(pending, handlers.onError).then((adopted) => {
      if (handlers.onAdopt && Object.keys(adopted).length > 0) {
        handlers.onAdopt(adopted);
      }
    });
  }, 600);
}
