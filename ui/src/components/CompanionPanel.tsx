import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import {
  COMPANION_EVENTS_PATH,
  COMPANION_SCREEN_PATH,
  companionDocument,
  normalizeCompanionEvent,
  type CompanionEvent,
} from "../companion";

export interface CompanionPanelProps {
  workspace: string | null;
  revision?: number;
  onSend?: (text: string) => void;
  empty?: ReactNode;
  fill?: boolean;
}

let appendQueue: Promise<void> = Promise.resolve();

function appendCompanionEvent(
  workspace: string,
  event: CompanionEvent,
): Promise<void> {
  const run = async () => {
    if (!isTauri()) return;
    let existing = "";
    try {
      existing = await invoke<string>("read_workspace_file", {
        workspace,
        relative: COMPANION_EVENTS_PATH,
      });
    } catch {
      // The events file is created by the first choice.
    }
    await invoke("write_workspace_file", {
      workspace,
      relative: COMPANION_EVENTS_PATH,
      content: `${existing}${JSON.stringify(event)}\n`,
    });
  };
  appendQueue = appendQueue.then(run, run);
  return appendQueue;
}

export function CompanionPanel({
  workspace,
  revision = 0,
  onSend,
  empty,
  fill = false,
}: CompanionPanelProps) {
  const t = useT();
  const [screen, setScreen] = useState<string | null>(null);
  const [selected, setSelected] = useState<CompanionEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  async function load() {
    if (!isTauri() || !workspace) {
      setScreen(null);
      return;
    }
    try {
      const html = await invoke<string>("read_workspace_file", {
        workspace,
        relative: COMPANION_SCREEN_PATH,
      });
      setScreen(html.trim() ? html : null);
    } catch {
      setScreen(null);
    }
  }

  useEffect(() => {
    void load();
  }, [workspace, revision]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (
        event.source &&
        event.source !== iframeRef.current?.contentWindow
      ) {
        return;
      }
      const choiceEvent = normalizeCompanionEvent(event.data);
      if (!choiceEvent) return;
      setSelected(choiceEvent);
      if (workspace) {
        void appendCompanionEvent(workspace, choiceEvent).catch(() => {
          setError(t("无法写入可视化选择"));
        });
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [workspace]);

  if (!screen) return empty ?? null;

  const choice = selected?.label || selected?.choice || "";

  return (
    <details
      open
      className={
        fill
          ? "flex h-full min-h-0 w-full flex-col rounded-xl border border-border/70 bg-card text-xs"
          : "mx-auto w-full rounded-xl border border-border/70 bg-card text-xs"
      }
    >
      <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 font-medium">
        <span>{t("可视化选项")}</span>
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            void load();
          }}
          className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {t("刷新")}
        </button>
      </summary>
      <div
        className={
          fill
            ? "flex min-h-0 flex-1 flex-col border-t border-border px-3 py-2"
            : "border-t border-border px-3 py-2"
        }
      >
        <iframe
          ref={iframeRef}
          title={t("可视化选项")}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={companionDocument(screen)}
          className={
            fill
              ? "min-h-0 w-full flex-1 rounded border border-border bg-background"
              : "h-[360px] w-full rounded border border-border bg-background"
          }
        />
        {selected ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">
              {t("已选择 {choice}", { choice })}
            </span>
            {onSend ? (
              <button
                type="button"
                onClick={() =>
                  onSend(t("可视化选择：{choice}", { choice }))
                }
                className="rounded-md bg-primary px-2 py-1 text-primary-foreground"
              >
                {t("发送给智能体")}
              </button>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </details>
  );
}
