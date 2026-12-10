import type { TranscriptItem } from "./acp/transcript";
import { skillHits } from "./skillUsage";

const STORAGE_KEY = "zoder.skillUsage.v1";
const SEEN_LIMIT = 2000;

export interface SkillUsageTotals {
  counts: Record<string, number>;
  seen: string[];
}

export function loadSkillUsage(): SkillUsageTotals {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { counts: {}, seen: [] };
    const parsed = JSON.parse(raw) as Partial<SkillUsageTotals>;
    const counts: Record<string, number> = {};
    if (parsed.counts && typeof parsed.counts === "object") {
      for (const [name, value] of Object.entries(parsed.counts)) {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
          counts[name] = value;
        }
      }
    }
    const seen = Array.isArray(parsed.seen)
      ? parsed.seen.filter((id): id is string => typeof id === "string")
      : [];
    return { counts, seen };
  } catch {
    return { counts: {}, seen: [] };
  }
}

export function saveSkillUsage(totals: SkillUsageTotals): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(totals));
  } catch {
    // Storage full or unavailable: usage totals are best-effort.
  }
}

export function recordSkillUsage(
  items: TranscriptItem[] | null | undefined,
  totals: SkillUsageTotals = loadSkillUsage(),
): { totals: SkillUsageTotals; changed: boolean } {
  const seen = new Set(totals.seen);
  const counts = { ...totals.counts };
  let changed = false;
  for (const hit of skillHits(items)) {
    if (!hit.id || seen.has(hit.id)) continue;
    seen.add(hit.id);
    counts[hit.name] = (counts[hit.name] ?? 0) + 1;
    changed = true;
  }
  if (!changed) return { totals, changed };
  const seenList = [...seen];
  const trimmed =
    seenList.length > SEEN_LIMIT ? seenList.slice(-SEEN_LIMIT) : seenList;
  return { totals: { counts, seen: trimmed }, changed: true };
}

export function totalFor(totals: SkillUsageTotals, name: string): number {
  return totals.counts[name] ?? 0;
}

interface TrackerOptions {
  load?: () => SkillUsageTotals;
  save?: (totals: SkillUsageTotals) => void;
  schedule?: (callback: () => void) => void;
}

export function createSkillUsageTracker(options: TrackerOptions = {}) {
  const load = options.load ?? loadSkillUsage;
  const save = options.save ?? saveSkillUsage;
  const schedule =
    options.schedule ??
    ((callback: () => void) => {
      window.setTimeout(callback, 500);
    });
  let totals: SkillUsageTotals | null = null;
  let pending: TranscriptItem[] | null = null;
  let scheduled = false;

  return (items: TranscriptItem[] | null | undefined) => {
    pending = items ?? null;
    if (scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      const base = totals ?? load();
      const result = recordSkillUsage(pending, base);
      totals = result.totals;
      if (result.changed) save(result.totals);
    });
  };
}
