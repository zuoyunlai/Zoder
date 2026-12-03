import type { SessionInfo } from "@agentclientprotocol/sdk";

export interface SessionListProps {
  sessions: SessionInfo[];
  currentId: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
}

function formatTime(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SessionList({
  sessions,
  currentId,
  onOpen,
  onNew,
}: SessionListProps) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-card">
      <div className="p-3">
        <button
          type="button"
          onClick={onNew}
          className="w-full rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
        >
          新建会话
        </button>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {sessions.map((session) => (
          <li key={session.sessionId} className="mb-1">
            <button
              type="button"
              onClick={() => onOpen(session.sessionId)}
              className={`w-full rounded-md px-3 py-2 text-left text-sm ${
                currentId === session.sessionId
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-muted"
              }`}
            >
              <span className="block truncate">
                {session.title ?? session.sessionId}
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {formatTime(session.updatedAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
