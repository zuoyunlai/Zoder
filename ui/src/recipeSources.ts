import type { RecipeDefinition } from "./recipes";

export const RECIPE_SOURCES_KEY = "zoder.recipeSources.v1";

const STORAGE_KEY = RECIPE_SOURCES_KEY;

export interface RecipeSourceEntry {
  originalHash: string;
  savedHash: string;
  source: string;
  importedAt: string;
}

type RecipeSourceStore = Record<string, RecipeSourceEntry>;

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

export function loadRecipeSources(): RecipeSourceStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const store: RecipeSourceStore = {};
    for (const [id, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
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
        importedAt: entry.importedAt,
      };
    }
    return store;
  } catch {
    return {};
  }
}

function saveRecipeSources(store: RecipeSourceStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // A full or disabled localStorage must not block recipe operations.
  }
}

export function recipeSourceFor(id: string): RecipeSourceEntry | undefined {
  return loadRecipeSources()[id];
}

export async function recordRecipeImport(
  id: string,
  recipe: RecipeDefinition,
  source: string,
): Promise<void> {
  const hash = await recipeHash(recipe);
  const store = loadRecipeSources();
  store[id] = {
    originalHash: hash,
    savedHash: hash,
    source,
    importedAt: new Date().toISOString(),
  };
  saveRecipeSources(store);
}

export async function recordRecipeSave(
  id: string,
  recipe: RecipeDefinition,
): Promise<void> {
  const store = loadRecipeSources();
  const entry = store[id];
  if (!entry) return;
  entry.savedHash = await recipeHash(recipe);
  saveRecipeSources(store);
}

export function removeRecipeSource(id: string): void {
  const store = loadRecipeSources();
  if (!(id in store)) return;
  delete store[id];
  saveRecipeSources(store);
}
