import { invoke, isTauri } from "@tauri-apps/api/core";
import { errorText } from "./errors";
import type { PromptAttachment } from "./attachments";
import { storedBootstrap } from "./bootstrap";
import { logWarn } from "./log";
import { createVersionedStorage } from "./settings/schema";
import { scopedSessionKey, splitScopedSessionKey } from "./sessionKeys";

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
  backendId?: string;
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

interface DraftSetInput {
  sessionId: string;
  backendId?: string;
  text: string;
  seq: number;
  attachments: PromptAttachment[];
}

interface RemoteTransport {
  list(): Promise<RemoteDraft[]>;
  set(input: DraftSetInput): Promise<DraftSaveResult>;
  delete(sessionId: string, backendId?: string): Promise<void>;
}

const tauriTransport: RemoteTransport = {
  list: () => invoke<RemoteDraft[]>("draft_list"),
  set: (input) =>
    invoke<DraftSaveResult>("draft_set", {
      sessionId: input.sessionId,
      backendId: input.backendId ?? null,
      text: input.text,
      seq: input.seq,
      attachments: input.attachments,
    }),
  delete: (sessionId, backendId) =>
    invoke("draft_delete", { sessionId, backendId: backendId ?? null }),
};

function draftBaseUrl(acpUrl: string): string | null {
  try {
    const url = new URL(acpUrl);
    url.protocol = url.protocol === "wss:" ? "https:" : "http:";
    url.pathname = "/";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function browserTransport(): RemoteTransport | null {
  const bootstrap = storedBootstrap();
  if (!bootstrap || bootstrap.readOnly) return null;
  const base = draftBaseUrl(bootstrap.acpUrl);
  if (!base) return null;
  const authorization = `Bearer ${bootstrap.token}`;
  const request = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: authorization,
        ...(init?.headers as Record<string, string> | undefined),
      },
    });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const data = (await response.json()) as { error?: unknown };
        if (typeof data.error === "string" && data.error) message = data.error;
      } catch {
        // Keep the status when the gateway did not send a JSON error body.
      }
      throw new Error(message);
    }
    return response;
  };
  return {
    list: async () => {
      const response = await request("/draft/list");
      const data = (await response.json()) as unknown;
      return Array.isArray(data) ? (data as RemoteDraft[]) : [];
    },
    set: async (input) => {
      const response = await request("/draft/set", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return (await response.json()) as DraftSaveResult;
    },
    delete: async (sessionId, backendId) => {
      await request("/draft/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, backendId: backendId ?? null }),
      });
    },
  };
}

function remoteTransport(): RemoteTransport | null {
  if (isTauri()) return tauriTransport;
  return browserTransport();
}

const synced = new Map<string, string>();
const syncedAttachments = new Map<string, string>();
const syncedAttachmentItems = new Map<string, PromptAttachment[]>();
let seqCounter = 0;

function nextSeq(): number {
  seqCounter = Math.max(Date.now() * 1000, seqCounter + 1);
  return seqCounter;
}

function attachmentSignature(items: PromptAttachment[] | undefined): string {
  return JSON.stringify(items ?? []);
}

async function pushDraft(
  transport: RemoteTransport,
  storageKey: string,
  text: string,
  attachments: PromptAttachment[],
  onError?: (message: string) => void,
): Promise<DraftSaveResult | null> {
  try {
    const { sessionId, backendId } = splitScopedSessionKey(storageKey);
    const baseline = syncedAttachmentItems.get(storageKey) ?? [];
    let result = await transport.set({
      sessionId,
      ...(backendId ? { backendId } : {}),
      text,
      seq: nextSeq(),
      attachments,
    });
    if (!result.accepted) {
      const serverAttachments = result.entry.attachments ?? [];
      const baselineSignatures = new Set(
        baseline.map((item) => attachmentSignature([item])),
      );
      const serverSignatures = new Set(
        serverAttachments.map((item) => attachmentSignature([item])),
      );
      const additions = attachments.filter((item) => {
        const signature = attachmentSignature([item]);
        return (
          !baselineSignatures.has(signature) && !serverSignatures.has(signature)
        );
      });
      if (additions.length > 0) {
        const merged = [...serverAttachments, ...additions];
        const retry = await transport.set({
          sessionId,
          ...(backendId ? { backendId } : {}),
          text: result.entry.text,
          seq: nextSeq(),
          attachments: merged,
        });
        result = retry.accepted
          ? {
              accepted: false,
              entry: {
                ...retry.entry,
                text: result.entry.text,
                attachments: merged,
              },
            }
          : retry;
      }
    }
    const entry = result.accepted
      ? { text, attachments }
      : {
          text: result.entry.text,
          attachments: result.entry.attachments ?? [],
        };
    synced.set(storageKey, entry.text);
    syncedAttachments.set(
      storageKey,
      attachmentSignature(entry.attachments),
    );
    syncedAttachmentItems.set(storageKey, entry.attachments);
    return result;
  } catch (error) {
    logWarn("drafts", error);
    onError?.(errorText(error));
    return null;
  }
}

async function deleteDraft(
  transport: RemoteTransport,
  storageKey: string,
): Promise<void> {
  try {
    const { sessionId, backendId } = splitScopedSessionKey(storageKey);
    await transport.delete(sessionId, backendId);
    synced.delete(storageKey);
    syncedAttachments.delete(storageKey);
    syncedAttachmentItems.delete(storageKey);
  } catch (error) {
    logWarn("drafts", error);
  }
}

export async function hydrateDrafts(): Promise<DraftSnapshot> {
  const local = loadDrafts();
  const transport = remoteTransport();
  if (!transport) return { drafts: local, attachments: {} };
  try {
    const remote = await transport.list();
    const drafts: Record<string, string> = { ...local };
    const attachments: Record<string, PromptAttachment[]> = {};
    const remoteIds = new Set<string>();
    for (const draft of remote) {
      const key = scopedSessionKey(draft.sessionId, draft.backendId);
      remoteIds.add(key);
      drafts[key] = draft.text;
      attachments[key] = draft.attachments ?? [];
      synced.set(key, draft.text);
      syncedAttachments.set(
        key,
        attachmentSignature(draft.attachments),
      );
      syncedAttachmentItems.set(
        key,
        draft.attachments ?? [],
      );
    }
    for (const [key, text] of Object.entries(local)) {
      if (!remoteIds.has(key) && text.trim()) {
        void pushDraft(transport, key, text, []);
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
  const transport = remoteTransport();
  if (!transport) return adopted;
  const sessionIds = new Set([
    ...Object.keys(snapshot.drafts),
    ...Object.keys(snapshot.attachments),
  ]);
  for (const storageKey of sessionIds) {
    const text = snapshot.drafts[storageKey] ?? "";
    const attachments = snapshot.attachments[storageKey] ?? [];
    const textChanged = synced.get(storageKey) !== text;
    const attachmentsChanged =
      syncedAttachments.get(storageKey) !== attachmentSignature(attachments);
    if (!textChanged && !attachmentsChanged) continue;
    if (!text.trim() && attachments.length === 0) {
      if (synced.has(storageKey) || syncedAttachments.has(storageKey)) {
        await deleteDraft(transport, storageKey);
      }
      continue;
    }
    const result = await pushDraft(
      transport,
      storageKey,
      text,
      attachments,
      onError,
    );
    if (result && !result.accepted) {
      adopted[storageKey] = {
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
  if (!remoteTransport()) return;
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
