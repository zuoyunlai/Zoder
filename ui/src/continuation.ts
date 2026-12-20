import type { TranscriptItem } from "./acp/transcript";
import { buildHandoffSeed, DEFAULT_HANDOFF_BUDGET } from "./handoffSeed";
import { cleanTerminalOutput } from "./terminalBackend";

export type ContinuationSourceKind = "chat" | "terminal";

export interface ContinuationTarget {
  backendId: string;
  name: string;
  kind: ContinuationSourceKind;
  /** Target supports resuming the source natively (without copying). */
  nativeResume: boolean;
  /** Target can import a trimmed transcript copy. */
  importable: boolean;
}

export interface ContinuationSupport {
  enabled: boolean;
  /** Human-readable key when disabled (UI passes it through t()). */
  reason?: string;
}

/** T054: continuation is enabled only when the target supports native resume or import. */
export function continuationSupport(target: ContinuationTarget): ContinuationSupport {
  if (target.nativeResume || target.importable) return { enabled: true };
  return {
    enabled: false,
    reason: "目标后端不支持原生续接或导入，无法继续",
  };
}

export interface ContinuationSeed {
  text: string;
  lossy: true;
  truncated: boolean;
  sourceKind: ContinuationSourceKind;
  sourceId?: string;
  sourceLabel?: string;
}

export interface ContinuationInput {
  sourceKind: ContinuationSourceKind;
  sourceId?: string;
  sourceLabel?: string;
  chatItems?: TranscriptItem[];
  terminalRaw?: string;
  budgetChars?: number;
}

/**
 * Builds the lossy continuation seed. Chat sources reuse the portable
 * handoff seed (no reasoning/tool/attachments); terminal sources are cleansed
 * of ANSI/control sequences and trimmed to the budget. The source is never
 * modified or deleted.
 */
export function buildContinuationSeed(input: ContinuationInput): ContinuationSeed {
  const budget = Math.max(16, Math.floor(input.budgetChars ?? DEFAULT_HANDOFF_BUDGET));
  if (input.sourceKind === "chat") {
    const handoff = buildHandoffSeed(input.chatItems ?? [], {
      budgetChars: budget,
      sourceThreadId: input.sourceId,
      sourceTitle: input.sourceLabel,
    });
    return {
      text: handoff.text.replace("[有损接力种子]", "[有损续接种子]"),
      lossy: true,
      truncated: handoff.truncated,
      sourceKind: "chat",
      sourceId: input.sourceId,
      sourceLabel: input.sourceLabel,
    };
  }
  const cleaned = cleanTerminalOutput(input.terminalRaw ?? "").trim();
  const header = `[有损续接种子]\n`;
  const available = Math.max(0, budget - header.length);
  let body = cleaned;
  let truncated = false;
  if (body.length > available) {
    truncated = true;
    body = available > 1 ? `${body.slice(0, available - 1)}…` : body.slice(0, available);
  }
  return {
    text: `${header}${body}`,
    lossy: true,
    truncated,
    sourceKind: "terminal",
    sourceId: input.sourceId,
    sourceLabel: input.sourceLabel,
  };
}
