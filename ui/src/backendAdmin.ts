/**
 * Thin IPC layer for the external-backend management page (FR-013).
 *
 * Every call goes straight to the command: nothing is cached, because
 * `backends.json` is the single source of truth and the Rust side re-reads it on
 * each command (`apps/desktop/src-tauri/src/bootstrap.rs`).
 *
 * The credential calls carry a value in one direction only: there is no read of
 * a stored environment value or WebSocket token, only the `*_present` probes
 * (FR-011, NFR-004). Never mirror a value into component state.
 */
import { invoke } from "@tauri-apps/api/core";
import type {
  BackendListView,
  BackendProfile,
  BackendTestView,
  DependencyProbeView,
  DiscoveredBackend,
  ResolvedPresetCommandView,
} from "./backendProfiles";
import type {
  McpGrantsFile,
  McpImportCandidate,
  McpImportSummary,
  McpOAuthStart,
  McpOAuthStatus,
  McpRegistryEntry,
  McpRegistryFile,
} from "./mcp";

export function listBackends(): Promise<BackendListView> {
  return invoke<BackendListView>("backend_list");
}

/** Replaces the profile with the same id, or appends it. Never touches secrets. */
export function saveBackend(profile: BackendProfile): Promise<BackendListView> {
  return invoke<BackendListView>("backend_save", { profile });
}

/** Deleting the active profile falls back to the bundled backend in Rust. */
export function deleteBackend(id: string): Promise<BackendListView> {
  return invoke<BackendListView>("backend_delete", { id });
}

export function selectBackend(id: string): Promise<BackendListView> {
  return invoke<BackendListView>("backend_select", { id });
}

/** Sets which backend new threads use without switching or clearing the view (P1 T012). */
export function setDefaultBackend(id: string): Promise<BackendListView> {
  return invoke<BackendListView>("backend_set_default", { id });
}

/** Static check for an unconfirmed profile; a live probe only for a confirmed one. */
export function testBackend(profile: BackendProfile): Promise<BackendTestView> {
  return invoke<BackendTestView>("backend_test", { profile });
}

export async function cancelBackendTest(): Promise<void> {
  await invoke("backend_test_cancel", { scope: "backend" });
}

export async function setBackendEnv(
  profileId: string,
  name: string,
  value: string,
): Promise<void> {
  await invoke("backend_env_set", { profileId, name, value });
}

export async function clearBackendEnv(
  profileId: string,
  name: string,
): Promise<void> {
  await invoke("backend_env_clear", { profileId, name });
}

export function backendEnvPresent(
  profileId: string,
  name: string,
): Promise<boolean> {
  return invoke<boolean>("backend_env_present", { profileId, name });
}

export async function setBackendToken(
  profileId: string,
  token: string,
): Promise<void> {
  await invoke("backend_token_set", { profileId, token });
}

export async function clearBackendToken(profileId: string): Promise<void> {
  await invoke("backend_token_clear", { profileId });
}

export function backendTokenPresent(profileId: string): Promise<boolean> {
  return invoke<boolean>("backend_token_present", { profileId });
}

/** Local discovery candidates (P1 T016): flat list, UI groups it. No processes spawned. */
export function discoverBackends(): Promise<DiscoveredBackend[]> {
  return invoke<DiscoveredBackend[]>("backend_discover");
}

/**
 * Which built-in adapter dependencies are installed (FR-016). Takes no
 * arguments on purpose: the probed tokens live only in the Rust preset table.
 */
export function probeBackendPresets(): Promise<DependencyProbeView[]> {
  return invoke<DependencyProbeView[]>("backend_probe_presets");
}

/**
 * A preset turned into a command the stdio supervisor can spawn. Rejects when
 * the preset cannot be prefilled (its command is missing, or `npx` resolved
 * only to the unspawnable `cmd.exe` shim); the form then shows guidance instead
 * of a command.
 */
export function resolveBackendPreset(
  id: string,
): Promise<ResolvedPresetCommandView> {
  return invoke<ResolvedPresetCommandView>("backend_resolve_preset", { id });
}


// ---- P2 T027: MCP host registry and grants IPC ---------------------------

export function listMcpRegistry(): Promise<McpRegistryFile> {
  return invoke<McpRegistryFile>("mcp_registry_list");
}

export function listMcpGrants(): Promise<McpGrantsFile> {
  return invoke<McpGrantsFile>("mcp_grants_list");
}

export function saveMcpRegistryEntry(
  entry: McpRegistryEntry,
): Promise<McpRegistryFile> {
  return invoke<McpRegistryFile>("mcp_registry_save", { entry });
}

export function deleteMcpRegistryEntry(
  hostId: string,
  serverId: string,
): Promise<McpRegistryFile> {
  return invoke<McpRegistryFile>("mcp_registry_delete", { hostId, serverId });
}

export function diagnoseMcpRegistryEntry(
  hostId: string,
  serverId: string,
): Promise<McpRegistryEntry> {
  return invoke<McpRegistryEntry>("mcp_registry_diagnose", {
    hostId,
    serverId,
  });
}

export function setMcpGrant(args: {
  hostId: string;
  backendId: string;
  workspaceId?: string | null;
  serverId: string;
  credentialDelivery?: { hostId: string; scopes: string[] } | null;
}): Promise<McpGrantsFile> {
  return invoke<McpGrantsFile>("mcp_grant_set", args);
}

export function clearMcpGrant(args: {
  hostId: string;
  backendId: string;
  workspaceId?: string | null;
  serverId: string;
}): Promise<McpGrantsFile> {
  return invoke<McpGrantsFile>("mcp_grant_clear", args);
}

export function mcpSecretSet(args: {
  hostId: string;
  serverId: string;
  field: string;
  value: string;
}): Promise<void> {
  return invoke<void>("mcp_secret_set", args);
}

export function mcpSecretClear(args: {
  hostId: string;
  serverId: string;
  field: string;
}): Promise<void> {
  return invoke<void>("mcp_secret_clear", args);
}

export function mcpSecretPresent(args: {
  hostId: string;
  serverId: string;
  field: string;
}): Promise<boolean> {
  return invoke<boolean>("mcp_secret_present", args);
}

export function scanMcpImports(workspace?: string): Promise<McpImportCandidate[]> {
  return invoke<McpImportCandidate[]>("mcp_import_scan", {
    workspace: workspace ?? null,
  });
}

export function applyMcpImports(args: {
  candidates: McpImportCandidate[];
  mode: "copy" | "move";
  confirm: boolean;
}): Promise<McpImportSummary> {
  return invoke<McpImportSummary>("mcp_import_apply", args);
}

export function mcpOauthBegin(hostId: string, serverId: string): Promise<McpOAuthStart> {
  return invoke<McpOAuthStart>("mcp_oauth_begin", { hostId, serverId });
}

export function mcpOauthCompleteLoopback(state: string): Promise<McpOAuthStatus> {
  return invoke<McpOAuthStatus>("mcp_oauth_complete_loopback", { state });
}

export function mcpOauthCompletePaste(
  state: string,
  callback: string,
): Promise<McpOAuthStatus> {
  return invoke<McpOAuthStatus>("mcp_oauth_complete_paste", { state, callback });
}

export function mcpOauthStatus(hostId: string, serverId: string): Promise<McpOAuthStatus> {
  return invoke<McpOAuthStatus>("mcp_oauth_status", { hostId, serverId });
}

export function mcpOauthSignOut(hostId: string, serverId: string): Promise<void> {
  return invoke<void>("mcp_oauth_sign_out", { hostId, serverId });
}

export interface AuditMethodCount {
  method: string;
  count: number;
  lastAt: number;
}

export interface AuditBackendStats {
  backendId: string;
  total: number;
  methods: AuditMethodCount[];
}

export function getAuditStats(): Promise<AuditBackendStats[]> {
  return invoke<AuditBackendStats[]>("audit_stats");
}
