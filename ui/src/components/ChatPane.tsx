import type { TranscriptItem } from "../acp/transcript";
import { turnDiffs } from "../acp/turnDiff";
import { Composer } from "./Composer";
import { DiffView } from "./DiffView";
import { MessageBubble } from "./MessageBubble";
import { ToolCallCard } from "./ToolCallCard";

export interface ChatPaneProps {
  items: TranscriptItem[];
  notice?: string | null;
  streaming: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSwitchToApprove?: () => void;
}

const PARSE_ERROR_MARKER = "The tool call could not be parsed";

export function degradationReason(items: TranscriptItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === "user") break;
    if (
      item.kind === "tool" &&
      item.status === "failed" &&
      item.output?.includes(PARSE_ERROR_MARKER)
    ) {
      return "模型工具调用解析失败，已按降级阶梯提示改用纯文本";
    }
  }
  return null;
}

export function ChatPane({
  items,
  notice,
  streaming,
  onSend,
  onCancel,
  onSwitchToApprove,
}: ChatPaneProps) {
  const degraded = degradationReason(items);
  const turn = turnDiffs(items);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {notice ? (
        <div
          role="status"
          className="mx-4 mt-3 rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-700 dark:text-sky-300"
        >
          {notice}
        </div>
      ) : null}
      {degraded ? (
        <div
          role="status"
          className="mx-4 mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
        >
          {degraded}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {items.map((item) =>
          item.kind === "tool" ? (
            <ToolCallCard
              key={item.id}
              title={item.title}
              status={item.status}
              output={item.output}
              diffs={item.diffs}
              onSwitchToApprove={onSwitchToApprove}
            />
          ) : (
            <MessageBubble key={item.id} item={item} />
          ),
        )}
      </div>
      {turn.length ? (
        <details className="mx-4 mb-2 rounded-md border border-border bg-card text-xs">
          <summary className="cursor-pointer px-3 py-2 font-medium">
            本轮改动 {turn.length} 个文件
          </summary>
          <div className="border-t border-border px-3 py-2">
            {turn.map((diff) => (
              <DiffView key={diff.path} {...diff} />
            ))}
          </div>
        </details>
      ) : null}
      <Composer streaming={streaming} onSend={onSend} onCancel={onCancel} />
    </div>
  );
}
