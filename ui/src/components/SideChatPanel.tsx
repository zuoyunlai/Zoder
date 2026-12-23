import { useEffect, useRef, useState } from "react";
import { MessageSquare, Send, Square, Trash2 } from "lucide-react";
import { transcriptText } from "../acp/transcript";
import { useT } from "../i18n";
import type { SideChatState } from "../state/store";
import { MessageBubble } from "./MessageBubble";
import { PermissionDialog } from "./PermissionDialog";
import { ToolCallCard } from "./ToolCallCard";

export interface SideChatPanelProps {
  sideChat: SideChatState | null;
  available?: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSend: (text: string) => void;
  onCancel: () => void;
  onAnswerPermission: (optionId: string) => void;
  onRejectPermission: () => void;
}

export function SideChatPanel({
  sideChat,
  available = true,
  onOpen,
  onClose,
  onSend,
  onCancel,
  onAnswerPermission,
  onRejectPermission,
}: SideChatPanelProps) {
  const t = useT();
  const [value, setValue] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const streaming = sideChat?.status === "streaming";
  const starting = sideChat?.status === "starting";
  const items = sideChat?.items ?? [];
  const lastText = items.length
    ? transcriptText(items[items.length - 1])
    : "";

  useEffect(() => {
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [items.length, lastText, sideChat?.status]);

  function submit() {
    const text = value.trim();
    if (!text || !sideChat || streaming || starting) return;
    onSend(text);
    setValue("");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{t("侧边对话")}</p>
          <p className="truncate text-[11px] text-muted-foreground">
            {t("临时会话，关闭后丢弃")}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("关闭侧边对话")}
          title={t("关闭侧边对话")}
          onClick={onClose}
          disabled={!sideChat}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        ref={listRef}
        className="app-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3"
      >
        {!sideChat ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <MessageSquare className="h-8 w-8 text-muted-foreground/60" />
            {available ? (
              <>
                <p className="max-w-[240px] text-xs text-muted-foreground">
                  {t("基于当前会话开启临时分叉，关闭后即丢弃。")}
                </p>
                <button
                  type="button"
                  onClick={onOpen}
                  className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
                >
                  {t("开始侧边对话")}
                </button>
              </>
            ) : (
              <p className="max-w-[240px] text-xs text-muted-foreground">
                {t("请先打开一个会话")}
              </p>
            )}
          </div>
        ) : starting ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t("正在创建侧边对话…")}
          </p>
        ) : sideChat.status === "error" && items.length === 0 ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-xs text-destructive">
              {t("侧边对话失败：{message}", {
                message: sideChat.error ?? "",
              })}
            </p>
            <button
              type="button"
              onClick={onOpen}
              className="rounded-md border border-border px-3 py-1 text-sm"
            >
              {t("重试")}
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {items.map((item) =>
              item.kind === "tool" ? (
                <ToolCallCard
                  key={item.id}
                  itemId={item.id}
                  title={item.title}
                  status={item.status}
                  output={item.output}
                  diffs={item.diffs}
                  rawInput={item.rawInput}
                  outcome={item.outcome}
                  toolName={item.toolName}
                  extensionName={item.extensionName}
                  toolKind={item.toolKind}
                  meta={item.meta}
                  subagent={item.subagent}
                />
              ) : (
                <MessageBubble key={item.id} item={item} />
              ),
            )}
            {sideChat.status === "error" && sideChat.error ? (
              <p role="alert" className="text-xs text-destructive">
                {sideChat.error}
              </p>
            ) : null}
          </div>
        )}
      </div>

      <div className="border-t border-border p-2">
        <div className="rounded-xl border border-border bg-background focus-within:border-primary/40">
          <textarea
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            rows={3}
            disabled={!sideChat || starting}
            placeholder={t("输入侧边问题，Enter 发送")}
            aria-label={t("侧边问题")}
            className="app-scroll block w-full resize-none bg-transparent px-3 py-2 text-sm outline-none disabled:opacity-50"
          />
          <div className="flex justify-end px-2 pb-2">
            {streaming ? (
              <button
                type="button"
                onClick={onCancel}
                aria-label={t("停止侧边对话")}
                title={t("停止侧边对话")}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
              >
                <Square className="h-3 w-3" />
                {t("停止")}
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!sideChat || starting || !value.trim()}
                aria-label={t("发送侧边问题")}
                title={t("发送侧边问题")}
                className="flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-40"
              >
                <Send className="h-3 w-3" />
                {t("发送")}
              </button>
            )}
          </div>
        </div>
      </div>

      {sideChat?.permission ? (
        <PermissionDialog
          permission={sideChat.permission}
          onAllow={onAnswerPermission}
          onReject={onRejectPermission}
        />
      ) : null}
    </div>
  );
}
