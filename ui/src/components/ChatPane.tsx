import type { TranscriptItem } from "../acp/transcript";
import { Composer } from "./Composer";
import { MessageBubble } from "./MessageBubble";
import { ToolCallCard } from "./ToolCallCard";

export interface ChatPaneProps {
  items: TranscriptItem[];
  streaming: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSwitchToApprove?: () => void;
}

export function ChatPane({
  items,
  streaming,
  onSend,
  onCancel,
  onSwitchToApprove,
}: ChatPaneProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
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
      <Composer streaming={streaming} onSend={onSend} onCancel={onCancel} />
    </div>
  );
}
