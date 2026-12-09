import type { RecipeDefinition } from "./recipes";
import { recipeHash } from "./recipeSources";

export const BUNDLE_VERSION = 1;
export const CATALOG_VERSION = 1;
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;

export interface SkillBundleItem {
  kind: "skill";
  name: string;
  hash: string;
  data: string;
}

export interface RecipeBundleItem {
  kind: "recipe";
  name: string;
  hash: string;
  recipe: RecipeDefinition;
}

export type BundleItem = SkillBundleItem | RecipeBundleItem;

export interface BundleManifest {
  version: typeof BUNDLE_VERSION;
  name: string;
  title: string;
  description?: string;
  createdAt: string;
  items: BundleItem[];
}

export interface CatalogBundle {
  name: string;
  title: string;
  description?: string;
  url: string;
}

export interface CatalogManifest {
  version: typeof CATALOG_VERSION;
  bundles: CatalogBundle[];
}

function fnv(text: string): string {
  let current = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    current ^= text.charCodeAt(index);
    current = Math.imul(current, 16777619) >>> 0;
  }
  return current.toString(16).padStart(8, "0");
}

export async function bundlePayloadHash(
  payload: string | RecipeDefinition,
): Promise<string> {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  if (globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  return fnv(text) + fnv(`${text}\u0000salt`);
}

export async function skillBundleItem(
  name: string,
  data: string,
): Promise<SkillBundleItem> {
  return { kind: "skill", name, data, hash: await bundlePayloadHash(data) };
}

export async function recipeBundleItem(
  name: string,
  recipe: RecipeDefinition,
): Promise<RecipeBundleItem> {
  return {
    kind: "recipe",
    name,
    recipe,
    hash: await recipeHash(recipe),
  };
}

export function bundleManifest(
  meta: { name: string; title: string; description?: string },
  items: BundleItem[],
): BundleManifest {
  return {
    version: BUNDLE_VERSION,
    name: meta.name,
    title: meta.title,
    description: meta.description,
    createdAt: new Date().toISOString(),
    items,
  };
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseBundle(text: string): BundleManifest {
  if (text.length > MAX_BUNDLE_BYTES) {
    throw new Error("集合包超过 4 MB");
  }
  const parsed: unknown = JSON.parse(text);
  const record = object(parsed);
  if (!record) throw new Error("集合包必须是对象");
  if (record.version !== BUNDLE_VERSION) {
    throw new Error(`不支持的集合包版本：${String(record.version)}`);
  }
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (!name || !title) throw new Error("集合包缺少 name 或 title");
  if (!Array.isArray(record.items) || record.items.length === 0) {
    throw new Error("集合包至少需要一个条目");
  }

  const items: BundleItem[] = [];
  for (const [index, raw] of record.items.entries()) {
    const item = object(raw);
    if (!item) throw new Error(`条目 ${index + 1} 必须是对象`);
    const kind = item.kind;
    const itemName = typeof item.name === "string" ? item.name : "";
    const hash = typeof item.hash === "string" ? item.hash : "";
    if (!itemName || !hash) throw new Error(`条目 ${index + 1} 缺少 name 或 hash`);
    if (kind === "skill") {
      if (typeof item.data !== "string" || !item.data) {
        throw new Error(`技能条目 ${itemName} 缺少 data`);
      }
      items.push({ kind: "skill", name: itemName, hash, data: item.data });
    } else if (kind === "recipe") {
      const recipe = object(item.recipe);
      if (!recipe) throw new Error(`配方条目 ${itemName} 缺少 recipe`);
      items.push({
        kind: "recipe",
        name: itemName,
        hash,
        recipe: recipe as unknown as RecipeDefinition,
      });
    } else {
      throw new Error(`条目 ${itemName} 的 kind 必须是 skill 或 recipe`);
    }
  }

  return {
    version: BUNDLE_VERSION,
    name,
    title,
    description:
      typeof record.description === "string" ? record.description : undefined,
    createdAt:
      typeof record.createdAt === "string"
        ? record.createdAt
        : new Date(0).toISOString(),
    items,
  };
}

export async function verifyBundle(bundle: BundleManifest): Promise<void> {
  for (const item of bundle.items) {
    const hash =
      item.kind === "skill"
        ? await bundlePayloadHash(item.data)
        : await recipeHash(item.recipe);
    if (hash !== item.hash) {
      throw new Error(`条目 ${item.name} 的哈希不匹配，集合包可能已被修改`);
    }
  }
}

export function parseCatalog(text: string): CatalogManifest {
  if (text.length > MAX_BUNDLE_BYTES) {
    throw new Error("catalog 超过 4 MB");
  }
  const parsed: unknown = JSON.parse(text);
  const record = object(parsed);
  if (!record) throw new Error("catalog 必须是对象");
  if (record.version !== CATALOG_VERSION) {
    throw new Error(`不支持的 catalog 版本：${String(record.version)}`);
  }
  if (!Array.isArray(record.bundles) || record.bundles.length === 0) {
    throw new Error("catalog 至少需要一个集合包");
  }
  const bundles: CatalogBundle[] = [];
  for (const [index, raw] of record.bundles.entries()) {
    const entry = object(raw);
    if (!entry) throw new Error(`catalog 条目 ${index + 1} 必须是对象`);
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const url = typeof entry.url === "string" ? entry.url.trim() : "";
    if (!name || !title || !url) {
      throw new Error(`catalog 条目 ${index + 1} 缺少 name、title 或 url`);
    }
    if (!/^https?:\/\//i.test(url)) {
      throw new Error(`catalog 条目 ${name} 的 url 必须是 http/https`);
    }
    bundles.push({
      name,
      title,
      description:
        typeof entry.description === "string" ? entry.description : undefined,
      url,
    });
  }
  return { version: CATALOG_VERSION, bundles };
}
