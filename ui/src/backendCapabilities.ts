import { useSyncExternalStore } from "react";
import type {
  AgentCapabilities,
  Implementation,
} from "@agentclientprotocol/sdk";
import { useAppStore } from "./state/store";

/**
 * Capability gate for the active ACP backend (FR-006/FR-007).
 *
 * Facts come from `docs/compatibility/acp-backends.md` (method table §3,
 * support matrix §4, degradation rules §6) and the decision order in
 * `docs/specs/external-backend/TECH.md` §5:
 *
 * 1. Standard ACP capabilities are read from `agentCapabilities` of the
 *    `initialize` handshake; a capability that is not advertised is `off`.
 * 2. goose-only extensions (`_goose/unstable/*`) depend on
 *    `agentInfo.name === "goose"`; any other agent turns them `off`.
 * 3. Rows that `initialize` cannot answer stay `unknown` until a call proves
 *    support: `modes`/`configOptions` are advertised per session response and
 *    arrive later through `recordCapabilityProbe`.
 *
 * A probe only ever refines an `unknown` row. Deterministic `on`/`off`
 * answers are never overridden, so a backend cannot widen its own gate by
 * claiming support for something the handshake already denied. Nothing here
 * narrows a row either: `goose acp` without `--enable-scheduler` still reads
 * `schedules` as `on`, so runtime degradation of such rows is recorded by the
 * call site through `recordCapabilityProbe` (T016). `safeRequest` stays
 * probe-free on purpose: only the call site knows which `CapabilityId` the
 * request belongs to.
 */

export type CapabilityId =
  | "core"
  | "listSessions"
  | "deleteSession"
  | "forkSession"
  | "modes"
  | "configOptions"
  | "suggest"
  | "tools"
  | "contextReport"
  | "skills"
  | "recipes"
  | "extensions"
  | "apps"
  | "schedules"
  | "diagnostics"
  | "dictation"
  | "sessionOps"
  | "runtimeConfig";

export type Availability = "on" | "off" | "unknown";

type SessionCapabilityField = "list" | "delete" | "fork";

type MatrixRule =
  /** Core ACP conversation: `initialize`, `session/new`, `session/prompt`, … */
  | { readonly kind: "core" }
  /** Advertised in `agentCapabilities.sessionCapabilities`. */
  | {
      readonly kind: "sessionCapability";
      readonly field: SessionCapabilityField;
    }
  /** Advertised per session (`newSession`/`loadSession`), never at initialize. */
  | { readonly kind: "sessionAdvertised" }
  /** goose `_goose/unstable/*` extension family. */
  | { readonly kind: "gooseExtension" }
  /** No backend serves it through the desktop bridge. */
  | { readonly kind: "unsupported" };

/** One row per capability; no per-id branching outside this table. */
const CAPABILITY_MATRIX: Record<CapabilityId, MatrixRule> = {
  core: { kind: "core" },
  listSessions: { kind: "sessionCapability", field: "list" },
  deleteSession: { kind: "sessionCapability", field: "delete" },
  forkSession: { kind: "sessionCapability", field: "fork" },
  modes: { kind: "sessionAdvertised" },
  configOptions: { kind: "sessionAdvertised" },
  suggest: { kind: "gooseExtension" },
  tools: { kind: "gooseExtension" },
  contextReport: { kind: "gooseExtension" },
  skills: { kind: "gooseExtension" },
  recipes: { kind: "gooseExtension" },
  extensions: { kind: "gooseExtension" },
  apps: { kind: "gooseExtension" },
  schedules: { kind: "gooseExtension" },
  diagnostics: { kind: "gooseExtension" },
  dictation: { kind: "gooseExtension" },
  sessionOps: { kind: "gooseExtension" },
  runtimeConfig: { kind: "unsupported" },
};

/**
 * Static answer for `id` given the last successful handshake. Pure: probes are
 * applied by {@link useCapability}, never here.
 */
export function availability(
  id: CapabilityId,
  agent: Implementation | null,
  caps: AgentCapabilities | null,
): Availability {
  const rule = CAPABILITY_MATRIX[id];
  switch (rule.kind) {
    case "core":
      return agent || caps ? "on" : "unknown";
    case "sessionCapability": {
      if (!caps) return "unknown";
      return caps.sessionCapabilities?.[rule.field] != null ? "on" : "off";
    }
    case "sessionAdvertised":
      return "unknown";
    case "gooseExtension": {
      // Capability-driven (P1 T013): the goose extension pack is advertised by
      // the handshake's `_meta.goose` capability marker, never by the agent's
      // display name. Without a handshake the row stays unknown; any backend
      // that omits the marker after handshaking is deterministically off until
      // a probe (if the row were unknown) says otherwise.
      const metaGoose = (
        caps as { _meta?: { goose?: unknown } } | null
      )?._meta?.goose;
      if (metaGoose != null) return "on";
      if (caps) return "off";
      return "unknown";
    }
    case "unsupported":
      return "off";
  }
}

type ProbeResult = "on" | "off";

/**
 * Probe results, keyed `${backendId}:${generation}:${id}` (P0 T003). Both the
 * backend id and its per-backend generation identify the runtime the probe
 * belongs to, so switching backends or bumping one backend's generation leaves
 * old entries unmatched and every row starts `unknown` again — no cleanup.
 */
const probes = new Map<string, ProbeResult>();
const listeners = new Set<() => void>();
let registryVersion = 0;

function currentIdentity(): { backendId: string; generation: number } {
  const status = useAppStore.getState().backendStatus;
  return {
    backendId: status?.activeId ?? "",
    generation: status?.generation ?? 0,
  };
}

function probeKey(
  backendId: string,
  generation: number,
  id: CapabilityId,
): string {
  return `${backendId}:${generation}:${id}`;
}

function notify(): void {
  registryVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Records what an actual call proved. Called by the call site once the
 * request settles — the `_goose/unstable/*` wrapper (T016) or the session
 * response handler — never by `safeRequest` itself. Applies only to rows
 * whose static answer is `unknown`.
 */
export function recordCapabilityProbe(
  id: CapabilityId,
  supported: boolean,
): void {
  const { backendId, generation } = currentIdentity();
  probes.set(probeKey(backendId, generation, id), supported ? "on" : "off");
  notify();
}

/** Clears every probe; used by tests and future backend switches. */
export function resetCapabilityProbes(): void {
  probes.clear();
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getRegistryVersion(): number {
  return registryVersion;
}

function applyProbe(
  id: CapabilityId,
  backendId: string,
  generation: number,
  fallback: Availability,
): Availability {
  if (fallback !== "unknown") return fallback;
  return probes.get(probeKey(backendId, generation, id)) ?? "unknown";
}

/**
 * Single composition both entry points share: the static row for the given
 * handshake with that generation's probe applied. Not a hook, so imperative
 * callers and the subscribed hook answer identically by construction.
 */
function capabilityAnswer(
  id: CapabilityId,
  agent: Implementation | null,
  caps: AgentCapabilities | null,
  backendId: string,
  generation: number,
): Availability {
  return applyProbe(id, backendId, generation, availability(id, agent, caps));
}

/**
 * Plain-call answer for imperative callers (store actions): the static row with
 * the probe recorded for the current generation applied. Same answer as
 * {@link useCapability} without a subscription — the caller passes the
 * handshake it already holds, so a store created by `createAppStore` can gate
 * on its own `backendInfo`. Generation and the probe registry are shared with
 * the running app store.
 */
export function effectiveAvailability(
  id: CapabilityId,
  agent: Implementation | null,
  caps: AgentCapabilities | null,
): Availability {
  const { backendId, generation } = currentIdentity();
  return capabilityAnswer(id, agent, caps, backendId, generation);
}

/**
 * Re-renders the caller when probes change. `backendInfo` may still describe a
 * previous runtime while a switch is failing; that is acceptable for gating
 * because static rows answer from the handshake and probes are generation
 * keyed.
 */
export function useCapability(id: CapabilityId): Availability {
  const info = useAppStore((state) => state.backendInfo);
  const identity = useAppStore((state) =>
    JSON.stringify([
      state.backendStatus?.activeId ?? "",
      state.backendStatus?.generation ?? 0,
    ]),
  );
  useSyncExternalStore(subscribe, getRegistryVersion, getRegistryVersion);
  const [backendId, generation] = JSON.parse(identity) as [string, number];
  return capabilityAnswer(
    id,
    info?.agentInfo ?? null,
    info?.agentCapabilities ?? null,
    backendId,
    generation,
  );
}
