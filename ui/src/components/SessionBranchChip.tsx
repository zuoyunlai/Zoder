import { useEffect, useRef, useState } from "react";
import { Check, GitBranch } from "lucide-react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { branchParentId } from "../state/store";
import { branchSeed } from "../branchSeeds";
import { useT } from "../i18n";

const BRANCH_MENU_WIDTH = 256;
const BRANCH_MENU_HEIGHT = 280;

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
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const parentId = branchParentId(session);

  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menu]);

  useEffect(() => {
    setMenu(null);
  }, [session.sessionId]);

  function toggleMenu() {
    if (menu) {
      setMenu(null);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = BRANCH_MENU_WIDTH;
    const height = BRANCH_MENU_HEIGHT;
    setMenu({
      left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - height - 8)),
    });
  }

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
    <div className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        title={label}
        onClick={toggleMenu}
        className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0" />
        <span className="max-w-40 truncate">{label}</span>
      </button>
      {menu ? (
        <>
          <div
            className="fixed inset-0 z-20"
            onClick={() => setMenu(null)}
          />
          <div
            role="menu"
            style={{ left: menu.left, top: menu.top }}
            className="fixed z-30 w-64 overflow-hidden rounded-xl border border-border bg-card shadow-xl"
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
                      setMenu(null);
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
        </>
      ) : null}
    </div>
  );
}
