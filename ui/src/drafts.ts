const STORAGE_KEY = "zoder.drafts";
const MAX_DRAFTS = 200;
const MAX_TOTAL_CHARS = 200_000;

export function loadDrafts(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "{}",
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const drafts: Record<string, string> = {};
    for (const [sessionId, text] of Object.entries(parsed)) {
      if (typeof text === "string") drafts[sessionId] = text;
    }
    return drafts;
  } catch {
    return {};
  }
}

export function saveDrafts(drafts: Record<string, string>) {
  const entries: Array<[string, string]> = [];
  let total = 0;
  for (const [sessionId, text] of Object.entries(drafts)) {
    if (!text.trim() || total + text.length > MAX_TOTAL_CHARS) continue;
    entries.push([sessionId, text]);
    total += text.length;
  }
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries.slice(-MAX_DRAFTS))),
    );
  } catch {
    // Drafts are best-effort when storage is unavailable or full.
  }
}
