import type { SessionInfo } from "@agentclientprotocol/sdk";
import { workspaceName } from "../workspace";

export interface SessionListProps {
  sessions: SessionInfo[];
  currentId: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRename: (session: SessionInfo) => void;
  onDelete: (session: SessionInfo) => void;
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

function EditIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="h-3.5 w-3.5"
      fill="currentColor"
    >
      <path d="M11.3 1.7a1 1 0 0 1 1.4 0l1.6 1.6a1 1 0 0 1 0 1.4L6.1 12.9 2 14l1.1-4.1 8.2-8.2zM3.6 11.2l-.4 1.6 1.6-.4 7.5-7.5-1.2-1.2-7.5 7.5z" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="h-3.5 w-3.5"
      fill="currentColor"
    >
      <path d="M6 1h4l.5 1H14v1.5H2V2h3.5L6 1zm-2.5 3.5h9L12 15H4L3.5 4.5zM6 6v6.5h1.3V6H6zm2.7 0v6.5H10V6H8.7z" />
    </svg>
  );
}

export function SessionList({
  sessions,
  currentId,
  onOpen,
  onNew,
  onRename,
  onDelete,
}: SessionListProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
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
        {sessions.map((session) => {
          const title = session.title ?? session.sessionId;
          const time = formatTime(session.updatedAt);
          const meta = [workspaceName(session.cwd), time]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={session.sessionId} className="mb-1">
              <div
                className={`flex items-center rounded-md ${
                  currentId === session.sessionId
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-muted"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onOpen(session.sessionId)}
                  className="min-w-0 flex-1 px-3 py-2 text-left text-sm"
                >
                  <span className="block truncate">{title}</span>
                  <span
                    className="mt-0.5 block truncate text-xs text-muted-foreground"
                    title={session.cwd}
                  >
                    {meta}
                  </span>
                </button>
                <span className="flex shrink-0 items-center gap-1 pr-2">
                  <button
                    type="button"
                    aria-label={`重命名 ${title}`}
                    title="重命名"
                    onClick={() => onRename(session)}
                    className="rounded p-1 text-muted-foreground hover:text-foreground"
                  >
                    <EditIcon />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除 ${title}`}
                    title="删除"
                    onClick={() => onDelete(session)}
                    className="rounded p-1 text-muted-foreground hover:text-destructive"
                  >
                    <TrashIcon />
                  </button>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
