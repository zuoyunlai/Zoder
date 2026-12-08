import { invoke, isTauri } from "@tauri-apps/api/core";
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
}

export interface DraftSaveResult {
  accepted: boolean;
  entry: RemoteDraft;
}

const synced = new Map<string, string>();
let seqCounter = 0;

function nextSeq(): number {
  seqCounter = Math.max(Date.now() * 1000, seqCounter + 1);
  return seqCounter;
}

async function pushDraft(
  sessionId: string,
  text: string,
  onError?: (message: string) => void,
): Promise<DraftSaveResult | null> {
  try {
    const result = await invoke<DraftSaveResult>("draft_set", {
      sessionId,
      text,
      seq: nextSeq(),
    });
    synced.set(sessionId, result.accepted ? text : result.entry.text);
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
  } catch (error) {
    logWarn("drafts", error);
  }
}

export async function hydrateDrafts(): Promise<Record<string, string>> {
  const local = loadDrafts();
  if (!isTauri()) return local;
  try {
    const remote = await invoke<RemoteDraft[]>("draft_list");
    const merged: Record<string, string> = { ...local };
    const remoteIds = new Set<string>();
    for (const draft of remote) {
      remoteIds.add(draft.sessionId);
      merged[draft.sessionId] = draft.text;
      synced.set(draft.sessionId, draft.text);
    }
    for (const [sessionId, text] of Object.entries(local)) {
      if (!remoteIds.has(sessionId) && text.trim()) {
        void pushDraft(sessionId, text);
      }
    }
    saveDrafts(merged);
    return merged;
  } catch (error) {
    logWarn("drafts", error);
    return local;
  }
}

export async function flushRemoteDrafts(
  drafts: Record<string, string>,
  onError?: (message: string) => void,
): Promise<Record<string, string>> {
  const adopted: Record<string, string> = {};
  if (!isTauri()) return adopted;
  for (const [sessionId, text] of Object.entries(drafts)) {
    if (synced.get(sessionId) === text) continue;
    if (!text.trim()) {
      if (synced.has(sessionId)) await deleteDraft(sessionId);
      continue;
    }
    const result = await pushDraft(sessionId, text, onError);
    if (result && !result.accepted) {
      adopted[sessionId] = result.entry.text;
    }
  }
  return adopted;
}

let saveTimer: number | undefined;
let pendingDrafts: Record<string, string> | null = null;

export interface DraftSyncHandlers {
  onAdopt?: (adopted: Record<string, string>) => void;
  onError?: (message: string) => void;
}

export function scheduleRemoteDraftSave(
  drafts: Record<string, string>,
  handlers: DraftSyncHandlers = {},
): void {
  if (!isTauri()) return;
  pendingDrafts = drafts;
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = undefined;
    const snapshot = pendingDrafts;
    pendingDrafts = null;
    if (!snapshot) return;
    void flushRemoteDrafts(snapshot, handlers.onError).then((adopted) => {
      if (handlers.onAdopt && Object.keys(adopted).length > 0) {
        handlers.onAdopt(adopted);
      }
    });
  }, 600);
}
