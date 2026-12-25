import { describe, expect, it } from "vitest";
import type { AgentCapabilities } from "@agentclientprotocol/sdk";
import {
  BRIDGE_CAPABILITIES,
  CONTRACT_VERSION,
  DEEP_CAPABILITIES,
  bundledContractHandshake,
  capabilityStates,
  contractSnapshot,
  deepCapability,
  deepProtectionState,
  readDeepContract,
} from "./backendContract";

function capsWith(meta: unknown): AgentCapabilities {
  return { _meta: meta } as unknown as AgentCapabilities;
}

describe("backend contract manifest (backend-contract FR-001)", () => {
  it("lists unique bridge and deep capabilities with three-state guarantees", () => {
    expect(CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    const ids = [
      ...BRIDGE_CAPABILITIES.map((entry) => entry.id),
      ...DEEP_CAPABILITIES.map((entry) => entry.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(BRIDGE_CAPABILITIES.length).toBeGreaterThan(0);
    expect(DEEP_CAPABILITIES.length).toBeGreaterThan(0);
    for (const entry of BRIDGE_CAPABILITIES) {
      expect(entry.layer).toBe("bridge");
      expect(entry.guarantees.full.length).toBeGreaterThan(0);
    }
    for (const entry of DEEP_CAPABILITIES) {
      expect(entry.layer).toBe("deep");
      expect(entry.source).toBe("bundled-goose");
      expect(entry.guarantees.full.length).toBeGreaterThan(0);
      expect(entry.guarantees.unavailable.length).toBeGreaterThan(0);
    }
  });

  it("ships a handshake that declares every deep capability", () => {
    const handshake = bundledContractHandshake();
    expect(handshake.version).toBe(CONTRACT_VERSION);
    expect([...handshake.capabilities].sort()).toEqual(
      DEEP_CAPABILITIES.map((entry) => entry.id).sort(),
    );
  });
});

describe("deep contract handshake (FR-002/FR-005)", () => {
  it("parses a valid declaration and ignores malformed payloads", () => {
    expect(
      readDeepContract(
        capsWith({
          zoder: { deepContract: { version: "1.0.0", capabilities: ["command-policy", "command-policy"] } },
        }),
      ),
    ).toEqual({ version: "1.0.0", capabilities: ["command-policy"] });
    expect(readDeepContract(null)).toBeNull();
    expect(readDeepContract({} as AgentCapabilities)).toBeNull();
    expect(readDeepContract(capsWith({ zoder: { deepContract: { version: "", capabilities: [] } } }))).toBeNull();
    expect(readDeepContract(capsWith({ zoder: { deepContract: { version: "1.0.0", capabilities: "x" } } }))).toBeNull();
  });

  it("never grants full protection without the bundled backend and a declaration", () => {
    const handshake = bundledContractHandshake();
    expect(deepProtectionState("workspace-trust", { kind: "bundled", handshake })).toBe("full");
    expect(deepProtectionState("workspace-trust", { kind: "bundled", handshake: null })).toBe("partial");
    expect(deepProtectionState("workspace-trust", { kind: "stdio", handshake })).toBe("partial");
    expect(deepProtectionState("claude-hooks", { kind: "bundled", handshake })).toBe("full");
    expect(deepProtectionState("claude-hooks", { kind: "stdio", handshake })).toBe("unavailable");
    expect(deepProtectionState("unknown-id", { kind: "bundled", handshake })).toBe("unavailable");
  });

  it("degrades a disabled deep capability to the bridge baseline", () => {
    const handshake = bundledContractHandshake();
    expect(
      deepProtectionState("workspace-trust", {
        kind: "bundled",
        handshake,
        disabled: ["workspace-trust"],
      }),
    ).toBe("partial");
    expect(
      deepProtectionState("claude-hooks", {
        kind: "bundled",
        handshake,
        disabled: ["claude-hooks"],
      }),
    ).toBe("unavailable");
  });

  it("degrades only the undeclared capability when the handshake is partial", () => {
    const handshake = { version: CONTRACT_VERSION, capabilities: ["command-policy"] };
    const states = capabilityStates("bundled", handshake);
    expect(states.find((entry) => entry.id === "command-policy")?.state).toBe("full");
    expect(states.find((entry) => entry.id === "workspace-trust")?.state).toBe("partial");
    expect(states.find((entry) => entry.id === "claude-hooks")?.state).toBe("unavailable");
  });

  it("derives the three-state view and diagnostics snapshot from the handshake", () => {
    const handshake = bundledContractHandshake();
    const caps = capsWith({ zoder: { deepContract: handshake } });
    const states = capabilityStates("bundled", readDeepContract(caps));
    expect(states.every((entry) => entry.state === "full")).toBe(true);
    const snapshot = contractSnapshot("bundled", caps);
    expect(snapshot.contractVersion).toBe(CONTRACT_VERSION);
    expect(snapshot.declared?.version).toBe(CONTRACT_VERSION);
    expect(snapshot.capabilities["workspace-trust"]).toBe("full");
    expect(deepCapability("command-policy")?.label).toBe("命令策略");
  });
});
