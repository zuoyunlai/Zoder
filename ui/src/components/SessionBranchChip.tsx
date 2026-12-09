import { useEffect, useRef, useState } from "react";
import { Check, GitBranch } from "lucide-react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { branchParentId } from "../state/store";
import { branchSeed } from "../branchSeeds";
import { useT } from "../i18n";

export interface SessionBranchChipProps {
  session: SessionInfo;
  sessions: SessionInfo[];
  onOpen: (id: string) => void;
}

export function SessionBranchChip({
  session,
  sessions,
  onOpen,
}: SessionBranchChipProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const parentId = branchParentId(session);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    setOpen(false);
  }, [session.sessionId]);

  if (!parentId) return null;

  const parent = sessions.find((item) => item.sessionId === parentId);
  const branches = sessions.filter(
    (item) =>
      item.sessionId === parentId || branchParentId(item) === parentId,
  );
  const label = parent
    ? t("分支自 {parent}", { parent: parent.title ?? parent.sessionId })
    : t("分支");

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        title={label}
        onClick={() => setOpen((value) => !value)}
        className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0" />
        <span className="max-w-40 truncate">{label}</span>
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-2 w-64 overflow-hidden rounded-xl border border-border bg-card shadow-xl"
        >
          <div className="max-h-64 overflow-y-auto py-1">
            {branches.map((branch) => {
              const seed = branchSeed(branch.sessionId);
              return (
                <button
                  key={branch.sessionId}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    if (branch.sessionId !== session.sessionId) {
                      onOpen(branch.sessionId);
                    }
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted"
                >
                  <span className="flex-1 truncate">
                    {branch.title ?? branch.sessionId}
                  </span>
                  {seed !== null ? (
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {t("继承 {count} 条消息", { count: seed })}
                    </span>
                  ) : null}
                  {branch.sessionId === session.sessionId ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
