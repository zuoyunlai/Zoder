import { invoke, isTauri } from "@tauri-apps/api/core";

/** Mirrors `apps/desktop/src-tauri/src/thread_store.rs` (P0 T006/T007). */
export type ThreadRelation = "main" | "delegated" | "fork" | "side";

export type ThreadIsolation =
  | { kind: "shared" }
  | { kind: "worktree"; path: string };

export interface ThreadHandoff {
  lossy: boolean;
  sourceThreadId?: string;
  sourceTitle?: string;
}

export interface ZoderThread {
  threadId: string;
  backendId: string;
  acpSessionId?: string;
  workspace: string;
  workspaceScope: "local" | "remote";
  hostId: string;
  title: string;
  relation: ThreadRelation;
  parentThreadId?: string;
  permissionMode?: string;
  isolation?: ThreadIsolation;
  handoff?: ThreadHandoff;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadsFile {
  version: number;
  threads: ZoderThread[];
}

export function emptyThreadsFile(): ThreadsFile {
  return { version: 1, threads: [] };
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) return emptyThreadsFile() as T;
  return invoke<T>(command, args);
}

export async function listThreads(): Promise<ThreadsFile> {
  if (!isTauri()) return emptyThreadsFile();
  return invoke<ThreadsFile>("thread_list");
}

export async function upsertThread(thread: ZoderThread): Promise<ThreadsFile> {
  return call<ThreadsFile>("thread_upsert", { thread });
}

export async function setThreadBinding(
  threadId: string,
  acpSessionId: string | null,
): Promise<ThreadsFile> {
  return call<ThreadsFile>("thread_set_binding", { threadId, acpSessionId });
}

export async function deleteThread(threadId: string): Promise<ThreadsFile> {
  return call<ThreadsFile>("thread_delete", { threadId });
}
