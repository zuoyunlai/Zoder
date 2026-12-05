import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, GitBranch, Search } from "lucide-react";
import { useT } from "../i18n";

interface GitBranches {
  current: string;
  branches: string[];
}

export interface BranchChipProps {
  workspace: string;
  branch: string;
  onSwitched?: (branch: string) => void;
  onError?: (message: string) => void;
}

export function BranchChip({
  workspace,
  branch,
  onSwitched,
  onError,
}: BranchChipProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [current, setCurrent] = useState(branch);
  const [loading, setLoading] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);

  useEffect(() => {
    setCurrent(branch);
  }, [branch]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setQuery("");
    void invoke<GitBranches>("workspace_git_branches", { workspace })
      .then((result) => {
        if (cancelled) return;
        setBranches(result.branches);
        setCurrent(result.current);
      })
      .catch((error) => {
        if (!cancelled) {
          onError?.(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, workspace]);

  async function checkout(next: string) {
    if (next === current) {
      setOpen(false);
      return;
    }
    setSwitching(next);
    try {
      await invoke("workspace_git_checkout", { workspace, branch: next });
      setCurrent(next);
      setOpen(false);
      onSwitched?.(next);
    } catch (error) {
      onError?.(error instanceof Error ? error.message : String(error));
    } finally {
      setSwitching(null);
    }
  }

  const filtered = branches.filter((item) =>
    item.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={t("分支")}
        title={current}
        onClick={() => setOpen((value) => !value)}
        className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0" />
        <span className="max-w-24 truncate">{current}</span>
      </button>
      {open ? (
        <div className="absolute bottom-full left-0 z-30 mb-2 w-64 overflow-hidden rounded-xl border border-border bg-card shadow-xl">
          <div className="max-h-64 overflow-y-auto py-1">
            {loading ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {t("加载中…")}
              </p>
            ) : filtered.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {t("未找到分支")}
              </p>
            ) : (
              filtered.map((item) => (
                <button
                  key={item}
                  type="button"
                  disabled={switching !== null}
                  onClick={() => void checkout(item)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50"
                >
                  <span className="flex-1 truncate">{item}</span>
                  {item === current ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : null}
                </button>
              ))
            )}
          </div>
          <div className="border-t border-border p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("搜索分支…")}
                aria-label={t("搜索分支…")}
                className="w-full rounded-md border border-input bg-background py-1 pl-7 pr-2 text-xs outline-none"
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
