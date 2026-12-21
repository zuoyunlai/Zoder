/**
 * Thin IPC layer for the remote workspace commands (remote-workspace T004/T017b/T017).
 *
 * Command and argument names follow `apps/desktop/src-tauri/src/bootstrap.rs` and
 * `remote_fs.rs`: Tauri maps them to camelCase, so a typo here is an `undefined`
 * argument on the Rust side. `remote_connect` takes an id and resolves to the remote
 * working directory the UI must enter; `remote_test` takes the whole profile so an
 * unsaved draft can be probed. Nothing is cached — `backends.json` plus the
 * Rust-side `BackendState` are the source of truth.
 *
 * `remote_test` and `remote_connect` spawn `ssh.exe`. Callers must be behind the
 * `RemoteWorkspace` feature flag (FR-009: a disabled flag starts no ssh).
 *
 * The `remote_fs_*` readers are the read-only half of FR-007; there is deliberately
 * no write, delete or rename wrapper here, because the backend has no such command.
 * Components go through this module rather than calling `invoke` directly so the
 * command names stay in one place (the rule `RemoteWorkspaceSettings.tsx` follows).
 *
 * It is a splitter, not a thin forwarder: a scoped reader picks the command per
 * call, so `scopedListDir` issues the local `list_workspace_dir` when no remote
 * session authorises the browse and only then the `remote_fs_*` one. Reading the
 * name list alone therefore does not tell you which backend a call reaches.
 */
import { invoke } from "@tauri-apps/api/core";
import type { BackendProfile } from "./backendProfiles";
import type { RemoteStatusView, RemoteTestView } from "./remoteStatus";
import type { DirEntry, DirListing } from "./workspace";

export function remoteStatus(): Promise<RemoteStatusView> {
  return invoke<RemoteStatusView>("remote_status");
}

/** The remote workspace path, or a refusal from the backend's own validation. */
export function remoteConnect(profileId: string): Promise<string> {
  return invoke<string>("remote_connect", { profileId });
}

/** Idempotent; Rust also closes the cached SFTP channel, so no extra teardown. */
export function remoteDisconnect(): Promise<void> {
  return invoke<void>("remote_disconnect");
}

export function remoteTest(profile: BackendProfile): Promise<RemoteTestView> {
  return invoke<RemoteTestView>("remote_test", { profile });
}

/**
 * Raises the cancel for the SSH dial in flight (T017c, FR-002 / AC-002).
 *
 * This is *not* a new command: it is the same `backend_test_cancel` the
 * "test connection" probe uses (`backendAdmin.ts:44`). The dial and the probe
 * register in one shared slot on the Rust side (`bootstrap.rs:TEST_CANCEL`), so
 * the handle that stops a probe is what stops a connect — which is also why the
 * panel keeps a probe and a dial off each other while either is running, and why
 * a cancel may only be raised while a dial is actually in flight.
 *
 * Single-shot: the Rust side takes the flag out of the slot, so a cancel that
 * arrives after the run finished cannot pre-cancel the next one.
 */
export async function cancelRemoteConnect(): Promise<void> {
  await invoke("backend_test_cancel", { scope: "remote" });
}

/**
 * One row of a remote listing, and the single row `remote_fs_stat` returns.
 * Mirrors `remote_fs::RemoteEntryView` (camelCase via serde), which is shaped
 * after `workspace::DirEntry` precisely so the existing tree model can consume
 * it. `path` is already confined to the granted root by `resolve_within`, so the
 * caller passes it back verbatim instead of doing its own path arithmetic.
 */
export interface RemoteEntryView {
  name: string;
  path: string;
  longname: string;
  isDir: boolean;
  size: number | null;
  mtimeMs: number | null;
}

/** `remote_fs::RemoteListing`. `truncated` is always honest; the backend never trims silently. */
export interface RemoteListing {
  path: string;
  entries: RemoteEntryView[];
  truncated: boolean;
}

/**
 * `remote_fs::RemoteTextFile`. There is no truncation flag because there is no
 * truncation: an oversized or non-UTF-8 file rejects with a Chinese error string
 * instead of arriving as a partial body.
 */
export interface RemoteTextFile {
  path: string;
  text: string;
}

/**
 * Lists one remote directory (capped server-side at 500 entries).
 *
 * `path` is handed to the backend unresolved: it is the verbatim
 * `RemoteEntryView.path` the previous reply produced (or `""` for the root).
 * Every command re-checks the live connection and the profile's trust and
 * answers with an already-sanitized Chinese string when it refuses, so callers
 * display the rejection instead of wrapping it in "未知错误".
 */
export function remoteFsList(
  profileId: string,
  path: string,
): Promise<RemoteListing> {
  return invoke<RemoteListing>("remote_fs_list", { profileId, path });
}

export function remoteFsReadText(
  profileId: string,
  path: string,
): Promise<RemoteTextFile> {
  return invoke<RemoteTextFile>("remote_fs_read_text", { profileId, path });
}

export function remoteFsStat(
  profileId: string,
  path: string,
): Promise<RemoteEntryView> {
  return invoke<RemoteEntryView>("remote_fs_stat", { profileId, path });
}

/**
 * Lists one directory through whichever filesystem the session currently owns: the
 * read-only remote command while a remote browse is authorised, the local workspace
 * otherwise (FR-007). `profileId` is the gate's answer (`remoteBrowseProfileId`), not
 * a value this function re-derives, so the two command names stay in one place and the
 * choice can be tested without rendering a component.
 */
export async function scopedListDir(
  profileId: string | null,
  workspace: string,
  relative: string,
): Promise<DirListing> {
  if (profileId) {
    const listing = await remoteFsList(profileId, relative);
    return {
      // `entry.path` is the backend's already-confined path and is handed straight back
      // on the next call; nothing here joins, trims or normalizes it.
      entries: listing.entries.map((entry) => ({
        name: entry.name,
        path: entry.path,
        isDir: entry.isDir,
      })),
      truncated: listing.truncated,
    };
  }
  const entries = await invoke<DirEntry[]>("list_workspace_dir", {
    workspace,
    relative,
  });
  return { entries, truncated: false };
}
