import type { TranscriptItem } from "./acp/transcript";

export const DEFAULT_HANDOFF_BUDGET = 12_000;

export type HandoffTrigger =
  | "user"
  | "error"
  | "quota"
  | "disconnect"
  | "timeout"
  | "manual";

/**
 * Only an explicit user action may start a handoff. Errors, quota exhaustion,
 * disconnects and timeouts never trigger or switch to another backend.
 */
export function automaticHandoffAllowed(trigger: HandoffTrigger): boolean {
  return trigger === "user";
}

export interface HandoffTargetOption {
  backendId: string;
  backendName: string;
}

export interface HandoffPreviewState {
  seed: HandoffSeed;
  sourceThreadId?: string;
  sourceBackendId: string;
  sourceTitle: string;
  targetBackendId: string;
  targetBackendName: string;
  targetOptions: HandoffTargetOption[];
}

export interface HandoffSeedOptions {
  budgetChars?: number;
  sourceThreadId?: string;
  sourceTitle?: string;
}

export interface HandoffSeed {
  /** Portable, lossy seed text ready to show in the preview. */
  text: string;
  /** Always true: reasoning, tool output and attachments are not portable. */
  lossy: true;
  truncated: boolean;
  sourceThreadId?: string;
  includedMessages: number;
  droppedMessages: number;
  /** Attachment count omitted from the seed (never serialized). */
  omittedAttachments: number;
}

interface PortableLine {
  role: "user" | "assistant";
  text: string;
}

function portableLines(items: TranscriptItem[]): {
  lines: PortableLine[];
  omittedAttachments: number;
} {
  const lines: PortableLine[] = [];
  let omittedAttachments = 0;
  for (const item of items) {
    if (item.kind === "user") {
      omittedAttachments += item.attachments?.length ?? 0;
      const text = item.text.trim();
      if (text) lines.push({ role: "user", text });
    } else if (item.kind === "assistant") {
      const text = (item.text ?? "").trim();
      if (text) lines.push({ role: "assistant", text });
    }
    // thought (reasoning), tool, error, notice and all attachments are excluded.
  }
  return { lines, omittedAttachments };
}

function truncate(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (max <= 1) return "…".slice(0, max);
  return `${text.slice(0, max - 1)}…`;
}

/**
 * Builds a budget-trimmed, lossy handoff seed from a transcript. Only plain
 * user/assistant text is portable: reasoning (`thought`), tool output,
 * attachments, errors and notices are omitted. Most recent messages win when
 * the budget is small; a single oversized message is truncated.
 */
export function buildHandoffSeed(
  items: TranscriptItem[],
  options: HandoffSeedOptions = {},
): HandoffSeed {
  const budget = Math.max(32, Math.floor(options.budgetChars ?? DEFAULT_HANDOFF_BUDGET));
  const sourceLabel = options.sourceTitle || options.sourceThreadId || "";
  const headerParts = ["[有损接力种子]", sourceLabel ? `来源：${sourceLabel}` : ""].filter(Boolean);
  const header = `${headerParts.join(" ")}\n`;
  const available = Math.max(0, budget - header.length);
  const { lines, omittedAttachments } = portableLines(items);
  if (lines.length === 0 || available === 0) {
    return {
      text: truncate(header.trimEnd(), budget),
      lossy: true,
      truncated: lines.length > 0,
      sourceThreadId: options.sourceThreadId,
      includedMessages: 0,
      droppedMessages: lines.length,
      omittedAttachments,
    };
  }
  const formatted = lines.map((line) => `[${line.role}] ${line.text}`);
  const kept: string[] = [];
  let used = 0;
  let truncated = false;
  let index = formatted.length - 1;
  for (; index >= 0; index -= 1) {
    const line = formatted[index];
    const separator = kept.length > 0 ? 2 : 0;
    const remaining = available - used - separator;
    if (remaining <= 0) break;
    if (line.length <= remaining) {
      kept.unshift(line);
      used += line.length + separator;
    } else if (kept.length === 0) {
      // Always keep a trimmed tail of the newest message.
      const clipped = truncate(line, remaining);
      kept.unshift(clipped);
      used += clipped.length;
      truncated = true;
      index -= 1;
      break;
    } else {
      truncated = true;
      break;
    }
  }
  const included = kept.length;
  const dropped = lines.length - included;
  const body = kept.join("\n\n");
  const text = `${header}${body}`;
  return {
    text,
    lossy: true,
    truncated: truncated || dropped > 0,
    sourceThreadId: options.sourceThreadId,
    includedMessages: included,
    droppedMessages: dropped,
    omittedAttachments,
  };
}
