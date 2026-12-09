import type { TranscriptItem } from "./acp/transcript";
import { transcriptText } from "./acp/transcript";

export interface MessageEstimate {
  label: string;
  tokens: number;
}

const KIND_LABELS: Record<string, string> = {
  user: "用户消息",
  assistant: "助手消息",
  tool: "工具调用",
  thought: "思考",
  error: "错误",
};

const MAX_ESTIMATES = 50;

export function estimateMessages(
  items: TranscriptItem[],
  translate: (key: string) => string,
  limit = MAX_ESTIMATES,
): MessageEstimate[] {
  const estimates: MessageEstimate[] = [];
  let index = 0;
  for (const item of items) {
    const text = transcriptText(item);
    if (!text.trim()) continue;
    index += 1;
    estimates.push({
      label: `${index}. ${translate(KIND_LABELS[item.kind] ?? item.kind)}`,
      tokens: Math.ceil(text.length / 4),
    });
  }
  return estimates.slice(-limit);
}
