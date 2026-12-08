import { invoke } from "@tauri-apps/api/core";
import type { SkillEntry } from "./skills";

export const SKILLS_LOCK_PATH = ".agents/skills/skills-lock.json";
export const SKILLS_LOCK_VERSION = 1;

export interface SkillLockEntry {
  hash: string;
  version?: string;
  source?: string;
}

export interface SkillsLock {
  version: typeof SKILLS_LOCK_VERSION;
  skills: Record<string, SkillLockEntry>;
}

export type SkillLockState = "locked" | "changed" | "untracked" | "missing";

export interface SkillLockStatus {
  name: string;
  state: SkillLockState;
  entry?: SkillEntry;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function fnvPart(seed: number, bytes: Uint8Array): string {
  let hash = seed >>> 0;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function fallbackHash(bytes: Uint8Array): string {
  return [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b]
    .map((seed) => fnvPart(seed, bytes) + fnvPart(seed ^ 0x5bd1e995, bytes))
    .join("");
}

async function digest(payload: string): Promise<string> {
  const bytes = new TextEncoder().encode(payload);
  if (globalThis.crypto?.subtle) {
    const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return hex(new Uint8Array(hash));
  }
  return fallbackHash(bytes);
}

export async function skillHash(entry: SkillEntry): Promise<string> {
  const payload = [
    entry.name,
    entry.description,
    entry.content,
    ...(entry.supportingFiles ?? []).slice().sort(),
  ].join("\u0000");
  return digest(payload);
}

export async function buildSkillsLock(
  entries: SkillEntry[],
  previous?: SkillsLock,
): Promise<SkillsLock> {
  const skills: Record<string, SkillLockEntry> = {};
  for (const entry of entries) {
    if (entry.global) continue;
    const prior = previous?.skills[entry.name];
    const lock: SkillLockEntry = { hash: await skillHash(entry) };
    const version = entry.properties?.version;
    const resolvedVersion =
      typeof version === "string" && version ? version : prior?.version;
    if (resolvedVersion) lock.version = resolvedVersion;
    const propertySource = entry.properties?.source;
    const resolvedSource =
      typeof propertySource === "string" && propertySource
        ? propertySource
        : prior?.source;
    if (resolvedSource) lock.source = resolvedSource;
    skills[entry.name] = lock;
  }
  return { version: SKILLS_LOCK_VERSION, skills };
}

export async function recordSkillLocks(
  workspace: string,
  entries: SkillEntry[],
  source?: string,
): Promise<void> {
  const project = entries.filter((entry) => !entry.global);
  if (project.length === 0) return;
  const lock =
    (await loadSkillsLock(workspace)) ?? {
      version: SKILLS_LOCK_VERSION,
      skills: {},
    };
  for (const entry of project) {
    const previous = lock.skills[entry.name];
    const lockEntry: SkillLockEntry = { hash: await skillHash(entry) };
    const version = entry.properties?.version;
    const resolvedVersion =
      typeof version === "string" && version ? version : previous?.version;
    if (resolvedVersion) lockEntry.version = resolvedVersion;
    const propertySource =
      typeof entry.properties?.source === "string"
        ? entry.properties.source
        : undefined;
    const entrySource = source ?? propertySource ?? previous?.source;
    if (entrySource) lockEntry.source = entrySource;
    lock.skills[entry.name] = lockEntry;
  }
  await saveSkillsLock(workspace, lock);
}

export async function recordSkillLock(
  workspace: string,
  entry: SkillEntry,
  source?: string,
): Promise<void> {
  await recordSkillLocks(workspace, [entry], source);
}

export async function removeSkillLock(
  workspace: string,
  name: string,
): Promise<void> {
  const lock = await loadSkillsLock(workspace);
  if (!lock || !(name in lock.skills)) return;
  delete lock.skills[name];
  await saveSkillsLock(workspace, lock);
}

export function parseSkillsLock(text: string): SkillsLock | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (record.version !== SKILLS_LOCK_VERSION) return null;
    const rawSkills = record.skills;
    if (!rawSkills || typeof rawSkills !== "object" || Array.isArray(rawSkills)) {
      return null;
    }
    const skills: Record<string, SkillLockEntry> = {};
    for (const [name, value] of Object.entries(
      rawSkills as Record<string, unknown>,
    )) {
      if (!value || typeof value !== "object") return null;
      const entry = value as Record<string, unknown>;
      if (typeof entry.hash !== "string" || !entry.hash) return null;
      skills[name] = {
        hash: entry.hash,
        version: typeof entry.version === "string" ? entry.version : undefined,
        source: typeof entry.source === "string" ? entry.source : undefined,
      };
    }
    return { version: SKILLS_LOCK_VERSION, skills };
  } catch {
    return null;
  }
}

export async function compareSkillsLock(
  entries: SkillEntry[],
  lock: SkillsLock,
): Promise<SkillLockStatus[]> {
  const project = entries.filter((entry) => !entry.global);
  const statuses: SkillLockStatus[] = [];
  for (const entry of project) {
    const locked = lock.skills[entry.name];
    const hash = await skillHash(entry);
    statuses.push({
      name: entry.name,
      entry,
      state: !locked
        ? "untracked"
        : locked.hash === hash
          ? "locked"
          : "changed",
    });
  }
  for (const name of Object.keys(lock.skills)) {
    if (!project.some((entry) => entry.name === name)) {
      statuses.push({ name, state: "missing" });
    }
  }
  return statuses;
}

export function skillNameConflict(
  entries: SkillEntry[],
  name: string,
  global: boolean,
): SkillEntry | undefined {
  return entries.find(
    (entry) => entry.name === name && entry.global !== global,
  );
}

export async function loadSkillsLock(
  workspace: string,
): Promise<SkillsLock | null> {
  try {
    const text = await invoke<string>("read_workspace_file", {
      workspace,
      relative: SKILLS_LOCK_PATH,
    });
    return parseSkillsLock(text);
  } catch {
    return null;
  }
}

export async function saveSkillsLock(
  workspace: string,
  lock: SkillsLock,
): Promise<void> {
  await invoke("write_workspace_file", {
    workspace,
    relative: SKILLS_LOCK_PATH,
    content: JSON.stringify(lock, null, 2) + "\n",
  });
}
