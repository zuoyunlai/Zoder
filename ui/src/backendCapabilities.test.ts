import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type {
  AgentCapabilities,
  Implementation,
  InitializeResponse,
} from "@agentclientprotocol/sdk";
import {
  availability,
  capabilityIdentity,
  recordCapabilityProbe,
  recordCapabilityProbeFor,
  resetCapabilityProbes,
  useCapability,
  type CapabilityId,
} from "./backendCapabilities";
import { useAppStore } from "./state/store";

const GOOSE: Implementation = { name: "goose", version: "1.62.0" };
const CLAUDE_CODE: Implementation = { name: "claude-code", version: "0.116.0" };

const ALL_SESSION_CAPS: AgentCapabilities = {
  sessionCapabilities: { list: {}, delete: {}, fork: {} },
};
const NO_SESSION_CAPS: AgentCapabilities = { sessionCapabilities: {} };
const LIST_ONLY_CAPS: AgentCapabilities = { sessionCapabilities: { list: {} } };
/** SDK: `null` and absence both mean "not advertised". */
const NULL_SESSION_CAPS: AgentCapabilities = {
  sessionCapabilities: { list: null, delete: null, fork: null },
};

const GOOSE_EXTENSIONS: CapabilityId[] = [
  "suggest",
  "tools",
  "contextReport",
  "skills",
  "recipes",
  "extensions",
  "apps",
  "schedules",
  "diagnostics",
  "dictation",
  "sessionOps",
];

const STANDARD_ROWS: CapabilityId[] = [
  "listSessions",
  "deleteSession",
  "forkSession",
];

function handshake(
  agentInfo: Implementation | null,
  agentCapabilities?: AgentCapabilities,
): InitializeResponse {
  // The goose extension pack is advertised through `_meta.goose` (P1 T013),
  // matching a real goose `initialize` response.
  const caps =
    agentCapabilities ??
    (agentInfo?.name === "goose"
      ? ({ _meta: { goose: {} } } as AgentCapabilities)
      : undefined);
  return { protocolVersion: 1, agentInfo, agentCapabilities: caps };
}

/** Seeds the tracked handshake and generation the hook reads. */
function setRuntime(
  info: InitializeResponse | null,
  generation = 1,
): void {
  act(() => {
    useAppStore.setState({
      backendInfo: info,
      backendStatus:
        generation === 0
          ? null
          : { generation, activeId: "test", kind: "stdio", state: "ready" },
    });
  });
}

function renderCapability(id: CapabilityId) {
  return renderHook(() => useCapability(id));
}

afterEach(() => {
  cleanup();
  resetCapabilityProbes();
  useAppStore.setState({ backendInfo: null, backendStatus: null });
});

describe("availability", () => {
  it("marks core on once the handshake returned anything", () => {
    expect(availability("core", GOOSE, null)).toBe("on");
    expect(availability("core", null, ALL_SESSION_CAPS)).toBe("on");
  });

  it("leaves core unknown before the first handshake", () => {
    expect(availability("core", null, null)).toBe("unknown");
  });

  it("reads standard rows from sessionCapabilities", () => {
    for (const id of STANDARD_ROWS) {
      expect(availability(id, GOOSE, ALL_SESSION_CAPS)).toBe("on");
      expect(availability(id, GOOSE, NO_SESSION_CAPS)).toBe("off");
    }
  });

  it("leaves standard rows unknown without a handshake", () => {
    for (const id of STANDARD_ROWS) {
      expect(availability(id, GOOSE, null)).toBe("unknown");
      expect(availability(id, null, null)).toBe("unknown");
    }
  });

  it("recognizes system prompt support from goose or the standard capability", () => {
    expect(
      availability(
        "systemPrompt",
        GOOSE,
        { _meta: { goose: {} } } as AgentCapabilities,
      ),
    ).toBe("on");
    expect(
      availability(
        "systemPrompt",
        CLAUDE_CODE,
        {
          sessionCapabilities: { systemPrompt: {} },
        } as unknown as AgentCapabilities,
      ),
    ).toBe("on");
    expect(availability("systemPrompt", CLAUDE_CODE, ALL_SESSION_CAPS)).toBe(
      "off",
    );
    expect(availability("systemPrompt", null, null)).toBe("unknown");
  });

  it("keeps sibling standard rows independent", () => {
    expect(availability("listSessions", GOOSE, LIST_ONLY_CAPS)).toBe("on");
    expect(availability("deleteSession", GOOSE, LIST_ONLY_CAPS)).toBe("off");
    expect(availability("forkSession", GOOSE, LIST_ONLY_CAPS)).toBe("off");
  });

  it("treats explicit null markers as unsupported", () => {
    for (const id of STANDARD_ROWS) {
      expect(availability(id, GOOSE, NULL_SESSION_CAPS)).toBe("off");
      expect(availability(id, CLAUDE_CODE, NULL_SESSION_CAPS)).toBe("off");
    }
    // `{}` advertises support; `null` does not.
    expect(availability("listSessions", GOOSE, ALL_SESSION_CAPS)).toBe("on");
  });

  it("never derives modes or config options from initialize", () => {
    expect(availability("modes", GOOSE, ALL_SESSION_CAPS)).toBe("unknown");
    expect(availability("configOptions", GOOSE, ALL_SESSION_CAPS)).toBe(
      "unknown",
    );
    expect(availability("modes", CLAUDE_CODE, null)).toBe("unknown");
    expect(availability("configOptions", null, null)).toBe("unknown");
  });

  it("stays pure after a probe records support", () => {
    act(() => recordCapabilityProbe("modes", true));

    expect(availability("modes", GOOSE, null)).toBe("unknown");
    expect(availability("configOptions", GOOSE, ALL_SESSION_CAPS)).toBe(
      "unknown",
    );
  });

  it("gates the goose extension family on the declared capability, not the name", () => {
    const gooseCaps = { _meta: { goose: {} } } as AgentCapabilities;
    for (const id of GOOSE_EXTENSIONS) {
      expect(availability(id, GOOSE, gooseCaps)).toBe("on");
      // A backend declaring the marker gets the pack even with another name.
      expect(availability(id, CLAUDE_CODE, gooseCaps)).toBe("on");
      // Without the marker the row stays unknown until an actual method probe
      // proves support or returns -32601 (FR-005).
      expect(availability(id, GOOSE, ALL_SESSION_CAPS)).toBe("unknown");
      expect(availability(id, CLAUDE_CODE, ALL_SESSION_CAPS)).toBe("unknown");
      expect(availability(id, null, null)).toBe("unknown");
    }
  });

  it("keeps session operations inside the goose extension family", () => {
    const gooseCaps = { _meta: { goose: {} } } as AgentCapabilities;
    expect(availability("sessionOps", GOOSE, gooseCaps)).toBe("on");
    expect(availability("sessionOps", CLAUDE_CODE, ALL_SESSION_CAPS)).toBe(
      "unknown",
    );
    expect(availability("sessionOps", null, null)).toBe("unknown");
  });

  it("keeps runtime config off for every backend", () => {
    expect(availability("runtimeConfig", GOOSE, ALL_SESSION_CAPS)).toBe("off");
    expect(availability("runtimeConfig", CLAUDE_CODE, null)).toBe("off");
    expect(availability("runtimeConfig", null, null)).toBe("off");
  });
});

describe("useCapability", () => {
  it("answers static rows from the tracked handshake", () => {
    setRuntime(handshake(GOOSE));
    expect(renderCapability("suggest").result.current).toBe("on");
    expect(renderCapability("modes").result.current).toBe("unknown");
    expect(renderCapability("runtimeConfig").result.current).toBe("off");

    setRuntime(handshake(CLAUDE_CODE, {} as AgentCapabilities));
    expect(renderCapability("suggest").result.current).toBe("unknown");

    setRuntime(null);
    expect(renderCapability("suggest").result.current).toBe("unknown");
  });

  it("turns an unknown row on after a successful probe", () => {
    setRuntime(handshake(GOOSE));
    const { result } = renderCapability("modes");
    expect(result.current).toBe("unknown");

    act(() => recordCapabilityProbe("modes", true));
    expect(result.current).toBe("on");
  });

  it("re-renders consumers when a probe reports failure", () => {
    setRuntime(handshake(GOOSE));
    const { result } = renderCapability("configOptions");
    expect(result.current).toBe("unknown");

    act(() => recordCapabilityProbe("configOptions", false));
    expect(result.current).toBe("off");
  });

  it("never overrides a deterministic answer", () => {
    setRuntime(handshake(GOOSE, NO_SESSION_CAPS));
    const listSessions = renderCapability("listSessions");
    expect(listSessions.result.current).toBe("off");

    const runtimeConfig = renderCapability("runtimeConfig");
    expect(runtimeConfig.result.current).toBe("off");

    act(() => {
      recordCapabilityProbe("listSessions", true);
      recordCapabilityProbe("runtimeConfig", true);
    });
    expect(listSessions.result.current).toBe("off");
    expect(runtimeConfig.result.current).toBe("off");
  });

  it("stops applying a probe after the generation bumps", () => {
    setRuntime(handshake(GOOSE), 1);
    const { result } = renderCapability("modes");

    act(() => recordCapabilityProbe("modes", true));
    expect(result.current).toBe("on");

    act(() =>
      useAppStore.setState({
        backendStatus: {
          generation: 2,
          activeId: "next",
          kind: "stdio",
          state: "ready",
        },
      }),
    );
    expect(result.current).toBe("unknown");
  });

  it("keys probes to generation 0 while no runtime status is known", () => {
    setRuntime(handshake(GOOSE), 0);
    const { result } = renderCapability("modes");
    expect(result.current).toBe("unknown");

    act(() => recordCapabilityProbe("modes", true));
    expect(result.current).toBe("on");
  });

  it("forgets every probe on reset", () => {
    setRuntime(handshake(GOOSE));
    const { result } = renderCapability("modes");

    act(() => recordCapabilityProbe("modes", true));
    expect(result.current).toBe("on");

    act(() => resetCapabilityProbes());
    expect(result.current).toBe("unknown");
  });

  it("enables a goose family on a non-goose backend after a successful method probe", () => {
    setRuntime(handshake(CLAUDE_CODE, {} as AgentCapabilities), 1);
    const tools = renderCapability("tools");
    expect(tools.result.current).toBe("unknown");
    act(() => recordCapabilityProbe("tools", true));
    expect(tools.result.current).toBe("on");
    act(() => recordCapabilityProbe("skills", false));
    expect(renderCapability("skills").result.current).toBe("off");
  });

  it("isolates probes per backend id and incarnation and fences stale probes", () => {
    act(() =>
      useAppStore.setState({
        backendInfo: handshake(CLAUDE_CODE, {} as AgentCapabilities),
        backendStatus: {
          generation: 1,
          incarnation: 1,
          activeId: "backend-a",
          kind: "stdio",
          state: "ready",
        },
      }),
    );
    const { result, rerender } = renderHook(() => useCapability("tools"));
    const oldIdentity = capabilityIdentity();
    act(() => recordCapabilityProbe("tools", true));
    expect(result.current).toBe("on");

    // Same generation/incarnation on another backend never sees A's probe.
    act(() =>
      useAppStore.setState({
        backendStatus: {
          generation: 1,
          incarnation: 1,
          activeId: "backend-b",
          kind: "stdio",
          state: "ready",
        },
      }),
    );
    rerender();
    expect(result.current).toBe("unknown");

    // Back to A, then restart with a new incarnation: old probe is fenced.
    act(() =>
      useAppStore.setState({
        backendStatus: {
          generation: 1,
          incarnation: 2,
          activeId: "backend-a",
          kind: "stdio",
          state: "ready",
        },
      }),
    );
    rerender();
    expect(result.current).toBe("unknown");

    // A stale async probe from the old incarnation cannot poison the new one.
    act(() => {
      expect(
        recordCapabilityProbeFor("tools", false, {
          ...oldIdentity,
          incarnation: 1,
        }),
      ).toBe(false);
    });
    rerender();
    expect(result.current).toBe("unknown");
  });
});
