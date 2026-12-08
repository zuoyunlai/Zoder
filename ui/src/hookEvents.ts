export interface HookEventInfo {
  name: string;
  firedByZoder: boolean;
  applicable?: boolean;
}

// Claude Code's documented hook events. firedByZoder reflects the events the
// sidecar actually dispatches; the rest are listed so the UI can say so.
export const HOOK_EVENTS: HookEventInfo[] = [
  { name: "PreToolUse", firedByZoder: true },
  { name: "PreToolUseResult", firedByZoder: true },
  { name: "PostToolUse", firedByZoder: true },
  { name: "PostToolUseFailure", firedByZoder: true },
  { name: "PostToolBatch", firedByZoder: true },
  { name: "UserPromptSubmit", firedByZoder: true },
  { name: "UserPromptExpansion", firedByZoder: true },
  { name: "Notification", firedByZoder: true },
  { name: "MessageDisplay", firedByZoder: true },
  { name: "Stop", firedByZoder: true },
  { name: "StopFailure", firedByZoder: true },
  { name: "SubagentStart", firedByZoder: true },
  { name: "SubagentStop", firedByZoder: true },
  { name: "PreCompact", firedByZoder: true },
  { name: "PostCompact", firedByZoder: true },
  { name: "SessionStart", firedByZoder: true },
  { name: "SessionEnd", firedByZoder: true },
  { name: "Setup", firedByZoder: true },
  { name: "PermissionRequest", firedByZoder: true },
  { name: "PermissionDenied", firedByZoder: true },
  { name: "TeammateIdle", firedByZoder: false, applicable: false },
  { name: "TaskCreated", firedByZoder: true },
  { name: "TaskCompleted", firedByZoder: true },
  { name: "ConfigChange", firedByZoder: true },
  { name: "CwdChanged", firedByZoder: true },
  { name: "DirectoryAdded", firedByZoder: false, applicable: false },
  { name: "FileChanged", firedByZoder: true },
  { name: "WorktreeCreate", firedByZoder: false, applicable: false },
  { name: "WorktreeRemove", firedByZoder: false, applicable: false },
  { name: "Elicitation", firedByZoder: true },
  { name: "ElicitationResult", firedByZoder: true },
  { name: "InstructionsLoaded", firedByZoder: true },
  // goose-specific events that predate the Claude Code taxonomy.
  { name: "BeforeReadFile", firedByZoder: true },
  { name: "AfterFileEdit", firedByZoder: true },
  { name: "BeforeShellExecution", firedByZoder: true },
  { name: "AfterShellExecution", firedByZoder: true },
];

const BY_NAME = new Map(HOOK_EVENTS.map((event) => [event.name, event]));

export function hookEventKnown(name: string): boolean {
  return BY_NAME.has(name);
}

export function hookEventFired(name: string): boolean {
  return BY_NAME.get(name)?.firedByZoder ?? false;
}

export function hookEventApplicable(name: string): boolean {
  return BY_NAME.get(name)?.applicable ?? true;
}

export function hookEventCounts(): { total: number; fired: number } {
  return HOOK_EVENTS.reduce(
    (counts, event) => ({
      total: counts.total + 1,
      fired: counts.fired + (event.firedByZoder ? 1 : 0),
    }),
    { total: 0, fired: 0 },
  );
}
