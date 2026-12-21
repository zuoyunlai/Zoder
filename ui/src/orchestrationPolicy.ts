/**
 * Persistent delegation allowlist (`orchestration-policy.json`, FR-013).
 * Every backend defaults to not delegable; the Rust orchestration MCP server
 * re-reads this file on each request and rejects undeclared backends/models.
 */
import { invoke } from "@tauri-apps/api/core";

export type DelegatePolicyTarget = {
  backendId: string;
  trusted: boolean;
  enabled: boolean;
  delegable: boolean;
  models: string[];
};

export type DelegateLimits = {
  maxChildren: number;
  maxDepth: number;
  maxConcurrency: number;
};

export const DEFAULT_DELEGATE_LIMITS: DelegateLimits = {
  maxChildren: 8,
  maxDepth: 2,
  maxConcurrency: 4,
};

export type DelegatePolicyFile = {
  version: number;
  targets: DelegatePolicyTarget[];
  limits?: DelegateLimits;
  allowCrossBackendThreads?: boolean;
};

export function getOrchestrationPolicy(): Promise<DelegatePolicyFile> {
  return invoke<DelegatePolicyFile>("orchestration_policy_get");
}

export function setOrchestrationPolicy(
  targets: DelegatePolicyTarget[],
  limits?: DelegateLimits,
  allowCrossBackendThreads?: boolean,
): Promise<DelegatePolicyFile> {
  return invoke<DelegatePolicyFile>("orchestration_policy_set", {
    targets,
    limits: limits ?? null,
    allowCrossBackendThreads: allowCrossBackendThreads ?? null,
  });
}

export function parsePolicyModels(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .filter((item, index, list) => list.indexOf(item) === index);
}
