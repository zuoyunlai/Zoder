/**
 * Remote workspace connection state (remote-workspace T017b).
 *
 * The shapes below mirror `apps/desktop/src-tauri/src/bootstrap.rs`
 * (`RemoteStatusView`, `RemoteTestView`), which is the authority; that file also
 * owns the classification and the sanitizing. Nothing here imports Tauri, so the
 * rules the UI applies to an event payload stay unit-testable on their own — the
 * same split the Rust side uses for `check_version` / `into_reply`.
 */

/** Tauri event carrying a `RemoteStatusView` (`bootstrap.rs:REMOTE_CHANGED_EVENT`). */
export const REMOTE_CHANGED_EVENT = "remote://changed";

export type RemoteConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "error";

/**
 * The tags `remote_ssh::SshError::type_tag()` emits, kept in sync by hand: Rust is
 * the authority, so a tag added there must be added here *and* to
 * `asRemoteErrorType` below. Declared here instead of imported from
 * `ConnectionBanner` so this module keeps no dependency on a component; the
 * banner's own union is structurally identical.
 *
 * An omitted tag does not fail the build — `asRemoteErrorType` folds it into
 * `"unknown"`, which silently undoes FR-008's requirement to distinguish causes.
 * `remoteStatus.test.ts` pins the full set against that failure.
 */
export type RemoteErrorType =
  | "auth_failed"
  | "timeout"
  | "unreachable"
  | "missing_ssh"
  | "host_key_unknown"
  | "remote_command_missing"
  | "unknown";

/** `RemoteStatusView` as serialized by Rust (camelCase, `Option` fields omitted). */
export interface RemoteStatusView {
  state: string;
  profileId?: string | null;
  reason?: string | null;
  errorType?: string | null;
  errorDetails?: string | null;
}

/**
 * `RemoteTestView` as serialized by Rust. Note there is no `truncated` field on
 * any remote view; the only cap surfaced in the UI is `RemoteListing.truncated`
 * (T016/T017), which is not part of this payload.
 */
export interface RemoteTestView {
  ok: boolean;
  problems: string[];
  reason?: string | null;
  elapsedMs?: number | null;
}

/** What the store keeps: the mirror of one `RemoteStatusView`'s error fields. */
export interface RemoteErrorInfo {
  type: string | null;
  details: string | null;
  reason: string | null;
}

const REMOTE_STATES: readonly string[] = [
  "idle",
  "connecting",
  "connected",
  "error",
];

/**
 * A state the UI does not know reads as `idle`: an unrecognized value must never
 * claim a live SSH child, because that would keep the local scope handed over to
 * a remote path nobody verified.
 */
export function normalizeRemoteState(state: string | undefined): RemoteConnectionState {
  return REMOTE_STATES.includes(state ?? "")
    ? (state as RemoteConnectionState)
    : "idle";
}

/** A trimmed string, or `null` for `null`, `undefined` and `""`. */
function text(value: string | null | undefined): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The store's mirror of a status payload. Rust clears `errorType` /
 * `errorDetails` whenever it leaves the error state, so a non-error view carries
 * no error at all — dropping it here as well keeps stale classification from
 * surviving into the next attempt.
 */
export function remoteErrorFrom(view: RemoteStatusView): RemoteErrorInfo | null {
  if (normalizeRemoteState(view.state) !== "error") return null;
  const type = text(view.errorType);
  const details = text(view.errorDetails);
  const reason = text(view.reason);
  if (type === null && details === null && reason === null) return null;
  return { type, details, reason };
}

/** The profile a status payload names, or `null` when it names none. */
export function remoteProfileIdFrom(view: RemoteStatusView): string | null {
  return normalizeRemoteState(view.state) === "idle"
    ? null
    : text(view.profileId);
}

export interface RemoteBannerProps {
  errorType: RemoteErrorType | null;
  errorDetails: string | null;
}

const NO_BANNER_ERROR: RemoteBannerProps = {
  errorType: null,
  errorDetails: null,
};

/**
 * What an error state should display, already reduced to the two fields the
 * banner consumes. Returns `null` while the connection is not in the error
 * state, so callers can render nothing instead of inventing a placeholder.
 */
export function remoteDisplayError(
  remoteState: RemoteConnectionState,
  remoteError: RemoteErrorInfo | null,
): RemoteBannerProps | null {
  if (remoteState !== "error" || !remoteError) return null;
  return {
    errorType: asRemoteErrorType(remoteError.type),
    errorDetails: remoteError.details,
  };
}

/**
 * Whether the remote connection contributes to `ConnectionBanner`, and with what.
 *
 * Kept separate from the local `error` string on purpose: a failed local
 * handshake is the more urgent problem and must not be relabelled as an SSH
 * error, so the classification only reaches the banner when nothing local is
 * already failing. An error state with no usable tag degrades to `unknown`,
 * which the banner renders as its sanitized details or a generic line.
 */
export function remoteBannerProps(input: {
  error: string | null;
  remoteState: RemoteConnectionState;
  remoteError: RemoteErrorInfo | null;
}): RemoteBannerProps {
  if (input.error) return NO_BANNER_ERROR;
  return remoteDisplayError(input.remoteState, input.remoteError) ?? NO_BANNER_ERROR;
}

function asRemoteErrorType(type: string | null): RemoteErrorType {
  switch (type) {
    case "auth_failed":
    case "timeout":
    case "unreachable":
    case "missing_ssh":
    case "host_key_unknown":
    case "remote_command_missing":
    case "unknown":
      return type;
    default:
      return "unknown";
  }
}

interface RemoteBrowseInput {
  workspaceScope: "local" | "remote";
  remoteState: RemoteConnectionState;
  remoteProfileId: string | null;
}

/**
 * The profile a read-only remote browse is authorised for right now, or `null` when
 * no feature session can serve one.
 *
 * `workspaceScope === "remote"` alone is not enough, and the store cannot simply
 * export the value that is (`remoteWorkspacePath` lives in the store closure):
 * an SSH *backend* rests in `"remote"` permanently because Rust derives the scope
 * from the active backend's kind (`bootstrap.rs:45`), with `remoteState` still
 * `idle`. Gating a read on the scope would point `remote_fs_*` at that backend's
 * own path — a directory the file commands were never authorised to open.
 *
 * Each condition mirrors one backend gate, so passing all three admits the call
 * rather than refusing it:
 * - scope `"remote"`: `state.workspace` is the remote path being browsed.
 * - `remoteState === "connected"`: `require_remote_scope` only passes on
 *   `Connected` (`workspace_scope.rs:25-35`).
 * - a non-null `remoteProfileId`: `require_connected_profile` compares the
 *   argument against the connected profile (`workspace_scope.rs:41-50`).
 *
 * A failed dial leaves `remoteState` `"error"` with the profile still recorded so
 * the settings panel can name the profile that failed, while the scope stays
 * `"local"` — this returns `null` for exactly that combination, which is why the
 * panel's `remoteProfileId` must not be the browse criterion on its own.
 */
export function remoteBrowseProfileId(
  input: RemoteBrowseInput,
): string | null {
  if (input.workspaceScope !== "remote") return null;
  if (input.remoteState !== "connected") return null;
  // Truthiness, not `=== null`: `""` is not a profile the backend can resolve, and
  // the callers already read the gate differently — `remoteAdmin.ts`'s `scopedListDir`
  // and `registry.ts` branch on truthiness while `WorkspaceTree.tsx:135` tests the
  // answer with `!== null`. Left alone, an empty id made the tree believe a remote
  // browse was live and then route the read through the local command.
  if (!input.remoteProfileId) return null;
  return input.remoteProfileId;
}
