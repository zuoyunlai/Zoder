/**
 * Thin IPC layer for the remote workspace commands (remote-workspace T004/T017b).
 *
 * Command and argument names follow `apps/desktop/src-tauri/src/bootstrap.rs`:
 * Tauri maps them to camelCase, so a typo here is an `undefined` argument on the
 * Rust side. `remote_connect` takes an id and resolves to the remote working
 * directory the UI must enter; `remote_test` takes the whole profile so an
 * unsaved draft can be probed. Nothing is cached — `backends.json` plus the
 * Rust-side `BackendState` are the source of truth.
 *
 * `remote_test` and `remote_connect` spawn `ssh.exe`. Callers must be behind the
 * `RemoteWorkspace` feature flag (FR-009: a disabled flag starts no ssh).
 */
import { invoke } from "@tauri-apps/api/core";
import type { BackendProfile } from "./backendProfiles";
import type { RemoteStatusView, RemoteTestView } from "./remoteStatus";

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
