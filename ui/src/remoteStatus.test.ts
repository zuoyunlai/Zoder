import { describe, expect, it } from "vitest";

import {
  normalizeRemoteState,
  remoteBannerProps,
  remoteBrowseProfileId,
  remoteDisplayError,
  remoteErrorFrom,
  remoteProfileIdFrom,
  type RemoteErrorType,
  type RemoteStatusView,
} from "./remoteStatus";

describe("normalizeRemoteState", () => {
  it("keeps the four states Rust emits", () => {
    for (const state of ["idle", "connecting", "connected", "error"]) {
      expect(normalizeRemoteState(state)).toBe(state);
    }
  });

  it("falls back to idle rather than trusting an unknown value", () => {
    // Claiming a live session off a value the UI does not know would hand the
    // local workspace scope over to a remote path nobody verified.
    expect(normalizeRemoteState("connected-ish")).toBe("idle");
    expect(normalizeRemoteState(undefined)).toBe("idle");
    expect(normalizeRemoteState("")).toBe("idle");
  });
});

describe("remoteErrorFrom", () => {
  it("carries the classification only in the error state", () => {
    const view: RemoteStatusView = {
      state: "error",
      profileId: "dev-box",
      reason: "SSH 连接失败",
      errorType: "auth_failed",
      errorDetails: "Permission denied (publickey,password).",
    };
    expect(remoteErrorFrom(view)).toEqual({
      type: "auth_failed",
      details: "Permission denied (publickey,password).",
      reason: "SSH 连接失败",
    });
  });

  it("drops a stale error the moment the state leaves error", () => {
    // Rust clears these fields on every non-error transition (`set_remote_state`
    // skips the clear when entering `Error`, which is what carries the tag), and the UI
    // must not keep the previous attempt's reason alive underneath a new one.
    const view: RemoteStatusView = {
      state: "connected",
      profileId: "dev-box",
      reason: "SSH 连接失败",
      errorType: "auth_failed",
      errorDetails: "Permission denied (publickey,password).",
    };
    expect(remoteErrorFrom(view)).toBeNull();
  });

  it("treats an empty string as absent", () => {
    const view: RemoteStatusView = {
      state: "error",
      errorType: "",
      errorDetails: "",
      reason: "",
    };
    expect(remoteErrorFrom(view)).toBeNull();
  });
});

describe("remoteProfileIdFrom", () => {
  it("names no profile while idle", () => {
    expect(remoteProfileIdFrom({ state: "idle", profileId: "dev-box" })).toBeNull();
  });

  it("keeps the profile through connecting and error", () => {
    // The banner has to say which profile failed, not just that something did.
    expect(remoteProfileIdFrom({ state: "error", profileId: "dev-box" })).toBe(
      "dev-box",
    );
    expect(
      remoteProfileIdFrom({ state: "connecting", profileId: "dev-box" }),
    ).toBe("dev-box");
  });
});

describe("remoteBannerProps", () => {
  const sshError: RemoteStatusView = {
    state: "error",
    profileId: "dev-box",
    errorType: "timeout",
    errorDetails: "Connection timed out",
  };

  it("yields nothing while the connection is healthy", () => {
    expect(
      remoteBannerProps({
        error: null,
        remoteState: "connected",
        remoteError: remoteErrorFrom(sshError),
      }),
    ).toEqual({ errorType: null, errorDetails: null });
  });

  it("never relabels a local handshake failure as an SSH error", () => {
    // The local error is the more urgent problem and owns the banner.
    expect(
      remoteBannerProps({
        error: "后端握手失败",
        remoteState: "error",
        remoteError: remoteErrorFrom(sshError),
      }),
    ).toEqual({ errorType: null, errorDetails: null });
  });

  it("degrades an unclassified SSH failure to the generic line", () => {
    // A tag the UI has never seen must still paint something. T019 adds more
    // tags on the Rust side, and this is what an unmapped one does before the
    // banner table catches up.
    expect(
      remoteBannerProps({
        error: null,
        remoteState: "error",
        remoteError: { type: "not_a_real_tag", details: null, reason: null },
      }).errorType,
    ).toBe("unknown");
  });
});

describe("RemoteErrorType whitelist (FR-008)", () => {
  /**
   * Copied from `SshError::type_tag()` in `apps/desktop/src-tauri/src/remote_ssh.rs`
   * (find it with `grep -n "fn type_tag"` — the line number moves with every
   * backend slice). Rust is the authority and this array is a hand copy of it: the
   * equality below is one local literal against another, so a tag added in Rust
   * only shows up here when somebody re-copies the list.
   *
   * Two layers are pinned on purpose, because the failure this guards is silent:
   * a tag Rust emits that the UI does not name is neither a build error nor a
   * red test, it is "发生了未知错误" on the user's screen.
   * - `EVERY_TAG` is a compile-time exhaustiveness check: adding a member to
   *   `RemoteErrorType` without adding it here fails `tsc -b`.
   * - the loop below is the runtime whitelist, i.e. `asRemoteErrorType`'s switch,
   *   which is the arm that actually drops a tag into `unknown`.
   * What neither can catch is Rust adding a tag without anyone editing this file;
   * the type system cannot see the backend. Recorded as a limitation.
   */
  const RUST_TYPE_TAGS = [
    "auth_failed",
    "timeout",
    "unreachable",
    "missing_ssh",
    "host_key_unknown",
    "remote_command_missing",
    "unknown",
  ] as const;

  const EVERY_TAG: Record<RemoteErrorType, true> = {
    auth_failed: true,
    timeout: true,
    unreachable: true,
    missing_ssh: true,
    host_key_unknown: true,
    remote_command_missing: true,
    unknown: true,
  };

  it("names exactly the tags type_tag() emits", () => {
    expect(Object.keys(EVERY_TAG).sort()).toEqual([...RUST_TYPE_TAGS].sort());
  });

  it.each(RUST_TYPE_TAGS)("keeps %s as itself instead of unknown", (tag) => {
    expect(
      remoteBannerProps({
        error: null,
        remoteState: "error",
        remoteError: { type: tag, details: null, reason: null },
      }).errorType,
    ).toBe(tag);
  });

  it("keeps a post-connect tag on a payload with empty details", () => {
    // `reconcile_remote_liveness` can degrade a session the UI already shows as
    // connected, and on the default Windows path ssh.exe exits 255 with no
    // stderr: the tag is then the only signal in the payload. Nothing may make an
    // error type imply "the dial never worked".
    const view: RemoteStatusView = {
      state: "error",
      profileId: "dev-box",
      errorType: "remote_command_missing",
      errorDetails: "",
      reason: "",
    };
    expect(
      remoteBannerProps({
        error: null,
        remoteState: normalizeRemoteState(view.state),
        remoteError: remoteErrorFrom(view),
      }),
    ).toEqual({
      errorType: "remote_command_missing",
      errorDetails: null,
    });
  });
});

describe("remoteDisplayError", () => {
  it("returns null instead of inventing a placeholder", () => {
    expect(remoteDisplayError("idle", null)).toBeNull();
    expect(remoteDisplayError("error", null)).toBeNull();
  });
});

describe("remoteBrowseProfileId", () => {
  const open = {
    workspaceScope: "remote",
    remoteState: "connected",
    remoteProfileId: "p1",
  } as const;

  it("authorises a browse only for a live session with a profile", () => {
    expect(remoteBrowseProfileId(open)).toBe("p1");
  });

  it("refuses while a local workspace is in scope", () => {
    // Routing a local tree at `remote_fs_*` would read a different host's files.
    expect(remoteBrowseProfileId({ ...open, workspaceScope: "local" })).toBeNull();
  });

  it("refuses for an SSH backend that merely rests in remote scope", () => {
    // The case the scope check alone gets wrong: `bootstrap.rs:45` derives the scope
    // from the backend kind, so `remote` is permanent with no session dialed.
    expect(remoteBrowseProfileId({ ...open, remoteState: "idle" })).toBeNull();
  });

  it("refuses before the dial finishes and after it fails", () => {
    // A failed dial keeps `remoteProfileId` so the settings panel can name the
    // profile, which is why the profile alone is not the criterion.
    expect(
      remoteBrowseProfileId({ ...open, remoteState: "connecting" }),
    ).toBeNull();
    expect(remoteBrowseProfileId({ ...open, remoteState: "error" })).toBeNull();
  });

  it("refuses an empty profile id", () => {
    expect(remoteBrowseProfileId({ ...open, remoteProfileId: null })).toBeNull();
    // `""` is not a profile the backend can resolve. Consumers split on this:
    // `remoteAdmin.ts` and `registry.ts` use truthy checks while the tree used
    // `!== null`, so an empty id passed one caller and not the other.
    expect(remoteBrowseProfileId({ ...open, remoteProfileId: "" })).toBeNull();
  });
});
