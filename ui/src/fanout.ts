export interface FanoutBackend {
  backendId: string;
  name: string;
  model?: string;
}

export interface FanoutRequest {
  backends: FanoutBackend[];
  workspace: string;
  /** Explicit user choice; defaults to independent worktrees when false. */
  sharedWorkspace?: boolean;
  /** Stable id used to name worktrees and thread ids. */
  fanoutId?: string;
}

export interface FanoutLane {
  backendId: string;
  name: string;
  model?: string;
  threadId: string;
  workspace: string;
  isolation:
    | { kind: "worktree"; path: string; branch: string }
    | { kind: "shared" };
}

export interface FanoutPlan {
  lanes: FanoutLane[];
  threads: Array<{ backendId: string; threadId: string; isolation: "worktree" | "shared" }>;
  sharedWarning?: string;
}

function trimWorkspace(workspace: string): string {
  return workspace.replace(/[\\/]+$/, "");
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "backend";
}

/**
 * Plans parallel fan-out of one prompt across multiple backends (P3 T045 /
 * FR-016). Every backend gets its own thread; by default each also gets an
 * independent worktree under `<workspace>/.worktrees`. Sharing the workspace
 * only happens on explicit choice and carries a concurrency warning.
 */
export function planFanout(request: FanoutRequest): FanoutPlan {
  const unique: FanoutBackend[] = [];
  const seen = new Set<string>();
  for (const backend of request.backends) {
    if (seen.has(backend.backendId)) continue;
    seen.add(backend.backendId);
    unique.push(backend);
  }
  if (unique.length === 0) {
    throw new Error("至少选择一个后端");
  }
  const workspace = trimWorkspace(request.workspace.trim());
  if (!workspace) {
    throw new Error("请先选择工作区");
  }
  const fanoutId = safeSegment(request.fanoutId ?? `f${Date.now()}`);
  const shared = request.sharedWorkspace === true;
  const lanes: FanoutLane[] = unique.map((backend) => {
    const segment = safeSegment(backend.backendId);
    const threadId = `fanout-${fanoutId}-${segment}`;
    if (shared) {
      return {
        backendId: backend.backendId,
        name: backend.name,
        model: backend.model,
        threadId,
        workspace,
        isolation: { kind: "shared" },
      };
    }
    const path = `${workspace}/.worktrees/zoder-${segment}-${fanoutId}`;
    return {
      backendId: backend.backendId,
      name: backend.name,
      model: backend.model,
      threadId,
      workspace: path,
      isolation: {
        kind: "worktree",
        path,
        branch: `zoder/fanout-${segment}-${fanoutId}`,
      },
    };
  });
  return {
    lanes,
    threads: lanes.map((lane) => ({
      backendId: lane.backendId,
      threadId: lane.threadId,
      isolation: lane.isolation.kind,
    })),
    sharedWarning: shared
      ? "已选择共享同一工作区：多个后端并行修改可能互相覆盖，请确认并发修改风险。"
      : undefined,
  };
}
