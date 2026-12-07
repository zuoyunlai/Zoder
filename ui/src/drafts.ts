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

export function saveDrafts(drafts: Record<string, string>) {
  const entries: Array<[string, string]> = [];
  let total = 0;
  for (const [sessionId, text] of Object.entries(drafts)) {
    if (!text.trim() || total + text.length > MAX_TOTAL_CHARS) continue;
    entries.push([sessionId, text]);
    total += text.length;
  }
  storage.save(Object.fromEntries(entries.slice(-MAX_DRAFTS)));
}
