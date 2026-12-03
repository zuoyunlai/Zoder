import type { TranscriptItem } from "../acp/transcript";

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

  return (
    <div
      className={`max-w-[80%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${
        isUser
          ? "self-end bg-primary text-primary-foreground"
          : "self-start bg-muted text-foreground"
      }`}
    >
      {item.text}
    </div>
  );
}
