/**
 * Wire shapes for external ACP backends (`backends.json`, `backend_*` commands)
 * and the pure mapping the trust dialog uses to describe what will run.
 *
 * Only the fields the UI reads are mirrored; `apps/desktop/src-tauri/src/backend.rs`
 * is the authority and stores no secret in the profile: stdio keeps environment
 * *names* and a WebSocket profile keeps a `tokenRef` handle.
 */

export type BackendTransport =
  | { kind: "bundled" }
  | {
      kind: "stdio";
      command: string;
      args: string[];
      cwd: string;
      envNames: string[];
    }
  | {
      kind: "terminal";
      command: string;
      args: string[];
      cwd: string;
      envNames: string[];
    }
  | { kind: "webSocket"; url: string; tokenRef?: string | null }
  | {
      kind: "ssh";
      host: string;
      user: string;
      port: number;
      identityFile?: string | null;
      remoteCommand: string;
      remoteWorkspace: string;
      connectTimeoutMs: number;
    };

export type BackendProfile = {
  id: string;
  name: string;
  transport: BackendTransport;
  trustedHash?: string | null;
  /**
   * List responses include the preinstalled goose backend as a normal entry
   * flagged `builtin: true`, and every entry carries whether it is trusted.
   * Profiles sent back to `backend_save`/`backend_test` omit both fields.
   */
  builtin?: boolean;
  trusted?: boolean;
  /** True when Zoder's model-provider page owns this backend's providers/keys. */
  providerConfig?: boolean;
  /** Declared adapter preset id (`goose`, `claude-code`, ...), if any. */
  preset?: string | null;
};

/** True for the goose backend that ships with Zoder. */
export function isBuiltinBackend(profile: BackendProfile): boolean {
  return profile.builtin === true;
}

/**
 * Whether the backend can be used without a confirmation step: the built-in
 * backend (no external command) or a profile whose target is already trusted.
 * Falls back to the stored hash for callers holding a profile saved locally.
 */
export function isTrustedBackend(profile: BackendProfile): boolean {
  if (profile.builtin === true) return true;
  if (typeof profile.trusted === "boolean") return profile.trusted;
  return Boolean(profile.trustedHash);
}

/**
 * Whether Zoder's model-provider settings configure this backend's providers
 * and API keys. External backends configure their own providers; only backends
 * the list marks `providerConfig` (today the bundled goose backend) are managed
 * from the model page. Falls back to the builtin flag for local profiles.
 */
export function hasManagedProviderConfig(profile: BackendProfile): boolean {
  if (typeof profile.providerConfig === "boolean") {
    return profile.providerConfig;
  }
  return profile.builtin === true;
}

/**
 * The label shown in pickers and lists. The built-in backend's label is UI
 * copy and goes through `t()`; every other backend shows its own name.
 */
export function backendLabel(
  profile: BackendProfile,
  t: (source: string) => string,
): string {
  return profile.builtin === true ? t("goose（内置）") : profile.name;
}

/**
 * Terminal-hosted profiles do not speak ACP and are started from the managed
 * terminal panel, so structured chat/fanout pickers must not offer them.
 */
export function isAcpBackendProfile(profile: BackendProfile): boolean {
  return profile.transport.kind !== "terminal";
}

/** The `initialize` handshake a live stdio probe reported (FR-008). */
export type BackendLiveTestView = {
  agentName?: string | null;
  agentVersion?: string | null;
  protocolVersion?: number | null;
  capabilities?: unknown;
};

/**
 * Result of `backend_test`. `hash` is the fingerprint of the profile *as sent*
 * and is what gets persisted as `trustedHash`; `confirmed` says whether the
 * stored `trustedHash` vouched for exactly this target. An unconfirmed profile
 * only gets the static check, so calling this on mount never spawns anything.
 */
export type BackendTestView = {
  ok: boolean;
  problems: string[];
  resolved?: string | null;
  hash: string;
  confirmed: boolean;
  live?: BackendLiveTestView | null;
  reason?: string | null;
  elapsedMs?: number | null;
};

export type BackendListView = {
  version: number;
  activeId: string;
  profiles: BackendProfile[];
};

/**
 * What `backend_probe_presets` reported for one built-in adapter dependency
 * (FR-016, AC-017). Advisory only: `resolved` is what `where.exe` printed, not a
 * command anything may spawn.
 */
export type DependencyProbeView = {
  token: string;
  available: boolean;
  resolved: string[];
};

/**
 * A built-in preset resolved into a command the stdio supervisor can spawn.
 * `backend_resolve_preset` either returns this or fails: the `cmd.exe` fallback
 * is never handed out, so a resolved command is always directly spawnable.
 */
export type ResolvedPresetCommandView = {
  command: string;
  args: string[];
};

/**
 * A labelled line of the confirmation. `labelKey` goes through `t()`; a `null`
 * value means the profile has nothing there and the dialog renders its own
 * localized placeholder, so no raw text is ever shown untranslated.
 */
export type BackendTargetRow = { labelKey: string; value: string | null };

/**
 * Drops the parts of a URL that can carry a credential: the query/fragment
 * (`?token=…`) and any `user:pass@` userinfo. Used only as a fallback when
 * `backend_test` could not resolve the target, because `resolved` is already
 * the redacted form the Rust side returns.
 */
function withoutUrlSecrets(url: string): string {
  const withoutQuery = url.split(/[?#]/, 1)[0] ?? "";
  return withoutQuery.replace(/^([a-zA-Z][\w+.-]*:\/\/)[^/@]*@/, "$1");
}

/**
 * What the user is about to trust, per transport. `resolved` is the absolute
 * executable `backend_test` resolved; without it the raw command is shown so a
 * failed or missing resolution is never hidden — nothing here trims a value.
 */
export function describeBackendTarget(
  transport: BackendTransport,
  resolved?: string | null,
): { rows: BackendTargetRow[] } {
  switch (transport.kind) {
    case "stdio":
      return {
        rows: [
          { labelKey: "可执行文件", value: resolved || transport.command },
          {
            labelKey: "参数",
            value: transport.args.length > 0 ? transport.args.join(" ") : null,
          },
          { labelKey: "工作目录", value: transport.cwd || null },
        ],
      };
    case "terminal":
      return {
        rows: [
          { labelKey: "可执行文件", value: resolved || transport.command },
          {
            labelKey: "参数",
            value: transport.args.length > 0 ? transport.args.join(" ") : null,
          },
          { labelKey: "工作目录", value: transport.cwd || null },
          {
            labelKey: "能力层级",
            value: "终端托管（降级）：不支持结构化审批卡/能力探测/工具卡",
          },
        ],
      };
    case "webSocket":
      return {
        rows: [
          {
            labelKey: "地址",
            value: resolved || withoutUrlSecrets(transport.url),
          },
        ],
      };
    case "ssh":
      return {
        rows: [
          {
            labelKey: "远程目标",
            value: `${transport.user}@${transport.host}:${transport.port}`,
          },
          { labelKey: "远程命令", value: transport.remoteCommand || null },
          { labelKey: "远程工作区", value: transport.remoteWorkspace || null },
        ],
      };
    case "bundled":
      // The bundled backend is not a confirmation case: nothing external runs.
      return { rows: [] };
  }
}

/** The short fingerprint the dialog shows; `trustedHash` stores the full one. */
export function shortFingerprint(hash: string): string {
  return hash.slice(0, 12);
}

/** Recursively sorts object keys; array order is content and is preserved. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source)
        .sort()
        .map((key) => [key, canonical(source[key])]),
    );
  }
  return value;
}

/**
 * Identity of a profile by content, for effects that must re-run only when the
 * target really changes. `JSON.stringify` alone is key-order sensitive, so an
 * equivalent profile with reordered fields would look different and — for an
 * already confirmed profile — trigger a second live probe.
 */
export function backendProfileKey(profile: BackendProfile): string {
  return JSON.stringify(canonical(profile));
}

/** One local discovery candidate returned by `backend_discover` (P1 T016 / FR-008). */
export type DiscoveredDependency = {
  token: string;
  available: boolean;
  resolved: string[];
};

export type DiscoveredBackend = {
  presetId: string;
  label: string;
  command: string;
  args: string[];
  available: boolean;
  group: "configured" | "discovered" | "needs-dependency" | "not-found";
  resolved?: string | null;
  dependencies: DiscoveredDependency[];
  minVersion?: string | null;
  surface: "structured" | "terminal" | "both";
  authHint?: string | null;
  sourceUrl?: string | null;
  verified: {
    status: "verified" | "user-installed" | "unverified";
    verifiedAt?: string | null;
  };
};
