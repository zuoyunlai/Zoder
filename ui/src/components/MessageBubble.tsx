import type { TranscriptItem } from "../acp/transcript";
import { MarkdownMessage } from "./MarkdownMessage";

type BubbleItem = Extract<
  TranscriptItem,
  { kind: "user" | "assistant" | "thought" | "error" }
>;

export function MessageBubble({ item }: { item: BubbleItem }) {
  if (item.kind === "error") {
    return (
      <div
        role="alert"
        className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
      >
        {item.text}
      </div>
    );
  }

  if (item.kind === "thought") {
    return (
      <div className="whitespace-pre-wrap text-xs italic text-muted-foreground">
        {item.text}
      </div>
    );
  }

  const isUser = item.kind === "user";

  if (isUser) {
    return (
      <div className="max-w-[80%] whitespace-pre-wrap self-end rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">
        {item.text}
      </div>
    );
  }

  return (
    <div className="max-w-[85%] self-start rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      <MarkdownMessage text={item.text} />
    </div>
  );
}
