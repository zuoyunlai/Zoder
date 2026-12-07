export interface HookEventInfo {
  name: string;
  firedByZoder: boolean;
}

// Claude Code's documented hook events. firedByZoder reflects the events the
// sidecar actually dispatches; the rest are listed so the UI can say so.
export const HOOK_EVENTS: HookEventInfo[] = [
  { name: "PreToolUse", firedByZoder: true },
  { name: "PreToolUseResult", firedByZoder: true },
  { name: "PostToolUse", firedByZoder: true },
  { name: "PostToolUseFailure", firedByZoder: true },
  { name: "PostToolBatch", firedByZoder: false },
  { name: "UserPromptSubmit", firedByZoder: true },
  { name: "UserPromptExpansion", firedByZoder: false },
  { name: "Notification", firedByZoder: true },
  { name: "MessageDisplay", firedByZoder: false },
  { name: "Stop", firedByZoder: true },
  { name: "StopFailure", firedByZoder: false },
  { name: "SubagentStart", firedByZoder: true },
  { name: "SubagentStop", firedByZoder: true },
  { name: "PreCompact", firedByZoder: true },
  { name: "PostCompact", firedByZoder: false },
  { name: "SessionStart", firedByZoder: true },
  { name: "SessionEnd", firedByZoder: true },
  { name: "Setup", firedByZoder: false },
  { name: "PermissionRequest", firedByZoder: false },
  { name: "PermissionDenied", firedByZoder: false },
  { name: "TeammateIdle", firedByZoder: false },
  { name: "TaskCreated", firedByZoder: false },
  { name: "TaskCompleted", firedByZoder: false },
  { name: "ConfigChange", firedByZoder: false },
  { name: "CwdChanged", firedByZoder: false },
  { name: "DirectoryAdded", firedByZoder: false },
  { name: "FileChanged", firedByZoder: false },
  { name: "WorktreeCreate", firedByZoder: false },
  { name: "WorktreeRemove", firedByZoder: false },
  { name: "Elicitation", firedByZoder: false },
  { name: "ElicitationResult", firedByZoder: false },
  { name: "InstructionsLoaded", firedByZoder: false },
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

export function hookEventCounts(): { total: number; fired: number } {
  return HOOK_EVENTS.reduce(
    (counts, event) => ({
      total: counts.total + 1,
      fired: counts.fired + (event.firedByZoder ? 1 : 0),
    }),
    { total: 0, fired: 0 },
  );
}
