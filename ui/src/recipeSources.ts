import { invoke } from "@tauri-apps/api/core";
import type { RecipeDefinition } from "./recipes";

export interface RecipeSourceEntry {
  originalHash: string;
  savedHash: string;
  source: string;
  sourceKind: "deeplink" | "content";
  importedAt: string;
}

type RecipeSourceStore = Record<string, RecipeSourceEntry>;

let cache: RecipeSourceStore | null = null;

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(",")}}`;
}

function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export async function recipeHash(recipe: RecipeDefinition): Promise<string> {
  const text = canonical(recipe);
  if (globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  return fnv(text) + fnv(`${text}\u0000salt`);
}

function parseStore(text: string): RecipeSourceStore {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  const store: RecipeSourceStore = {};
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    if (
      typeof entry.originalHash !== "string" ||
      typeof entry.savedHash !== "string" ||
      typeof entry.source !== "string" ||
      typeof entry.importedAt !== "string"
    ) {
      continue;
    }
    store[id] = {
      originalHash: entry.originalHash,
      savedHash: entry.savedHash,
      source: entry.source,
      sourceKind:
        entry.sourceKind === "content" || entry.sourceKind === "deeplink"
          ? entry.sourceKind
          : entry.source === "content"
            ? "content"
            : "deeplink",
      importedAt: entry.importedAt,
    };
  }
  return store;
}

export async function loadRecipeSources(): Promise<RecipeSourceStore> {
  if (cache) return cache;
  try {
    cache = parseStore(await invoke<string>("read_recipe_sources"));
  } catch {
    cache = {};
  }
  return cache;
}

export function resetRecipeSourcesCache(): void {
  cache = null;
}

export function recipeSourceFor(id: string): RecipeSourceEntry | undefined {
  return cache?.[id];
}

async function persist(store: RecipeSourceStore): Promise<void> {
  cache = store;
  await invoke("write_recipe_sources", {
    content: JSON.stringify(store),
  });
}

export async function recordRecipeImport(
  id: string,
  recipe: RecipeDefinition,
  source: string,
  sourceKind: "deeplink" | "content",
): Promise<void> {
  const hash = await recipeHash(recipe);
  const store = { ...(await loadRecipeSources()) };
  store[id] = {
    originalHash: hash,
    savedHash: hash,
    source,
    sourceKind,
    importedAt: new Date().toISOString(),
  };
  await persist(store);
}

export async function recordRecipeSave(
  id: string,
  recipe: RecipeDefinition,
): Promise<void> {
  const store = { ...(await loadRecipeSources()) };
  const entry = store[id];
  if (!entry) return;
  store[id] = { ...entry, savedHash: await recipeHash(recipe) };
  await persist(store);
}

export async function removeRecipeSource(id: string): Promise<void> {
  const store = { ...(await loadRecipeSources()) };
  if (!(id in store)) return;
  delete store[id];
  await persist(store);
}
