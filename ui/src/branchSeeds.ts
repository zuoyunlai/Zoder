import { createVersionedStorage } from "./settings/schema";

function parseSeeds(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const seeds: Record<string, number> = {};
  for (const [sessionId, count] of Object.entries(value)) {
    if (typeof count === "number" && Number.isFinite(count) && count >= 0) {
      seeds[sessionId] = Math.floor(count);
    }
  }
  return seeds;
}

const storage = createVersionedStorage<Record<string, number>>({
  key: "zoder.branchSeeds",
  version: 1,
  empty: () => ({}),
  parse: parseSeeds,
});

export function branchSeed(sessionId: string): number | null {
  const value = storage.load()[sessionId];
  return typeof value === "number" ? value : null;
}

export function recordBranchSeed(sessionId: string, count: number): void {
  const normalized = Math.floor(count);
  if (!sessionId || !Number.isFinite(normalized) || normalized < 0) return;
  const seeds = storage.load();
  seeds[sessionId] = normalized;
  storage.save(seeds);
}

export function forgetBranchSeed(sessionId: string): void {
  const seeds = storage.load();
  if (!(sessionId in seeds)) return;
  delete seeds[sessionId];
  storage.save(seeds);
}
