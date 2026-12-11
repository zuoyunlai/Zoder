import { useEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import {
  effectiveBindings,
  findCrossScopeDuplicates,
  setBindingWithConflictCheck,
} from "../../shortcuts/conflicts";
import { DEFAULT_SHORTCUT_COMMANDS } from "../../shortcuts/defaults";
import { ariaBinding, formatBinding } from "../../shortcuts/format";
import { bindingFromEvent } from "../../shortcuts/normalize";
import {
  applyOverrides,
  resetAll,
  resetBinding,
  useShortcutBindings,
} from "../../shortcuts/store";
import type {
  ShortcutBinding,
  ShortcutCommandMeta,
  ShortcutScope,
} from "../../shortcuts/types";

/** i18n source strings for scope ids; passed through t() like every other label. */
const SCOPE_LABELS: Record<ShortcutScope, string> = {
  global: "全局",
  dialog: "对话框",
  terminal: "终端",
  chat: "会话",
  input: "输入框",
  fileTree: "文件树",
};

interface PendingConflict {
  commandId: string;
  bindings: ShortcutBinding[];
  occupants: ShortcutCommandMeta[];
}

export function KeyboardSettings() {
  const t = useT();
  const overrides = useShortcutBindings();
  const [query, setQuery] = useState("");
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<PendingConflict | null>(null);
  const [confirmingResetAll, setConfirmingResetAll] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const resetAllRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<"trigger" | "search" | null>(null);

  // Runs after the confirm row unmounts, when the trigger is focusable again.
  useEffect(() => {
    if (confirmingResetAll) return;
    const target = returnFocusRef.current;
    if (target === null) return;
    returnFocusRef.current = null;
    if (target === "trigger") resetAllRef.current?.focus();
    else searchRef.current?.focus();
  }, [confirmingResetAll]);

  function submit(
    commandId: string,
    bindings: ShortcutBinding[],
    replace = false,
  ) {
    const outcome = setBindingWithConflictCheck(
      commandId,
      bindings,
      DEFAULT_SHORTCUT_COMMANDS,
      overrides,
      replace ? { replace: true } : undefined,
    );
    if (outcome.status === "conflict") {
      setConflict({ commandId, bindings, occupants: outcome.occupants });
      return;
    }
    setConflict(null);
    applyOverrides(outcome.overrides);
  }

  // The listener reads the latest submit through a ref, so it mounts once per
  // recording instead of re-adding itself on every render (useT returns a fresh closure).
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    if (recordingId === null) return;
    const commandId = recordingId;

    function onKeyDown(event: KeyboardEvent) {
      // Capture phase on window: the dispatcher listens in the bubble phase, so a
      // recorded Ctrl+K never opens the palette and Escape never closes the dialog.
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecordingId(null);
        return;
      }
      const binding = bindingFromEvent(event);
      // Bare modifiers, IME composition, auto-repeat and AltGr keep waiting.
      if (binding === null) return;
      setRecordingId(null);
      submitRef.current(commandId, [binding]);
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [recordingId]);

  // A query change can hide the row being recorded; the swallowed keys cannot
  // reach the search box, so this only covers programmatic/paste changes.
  useEffect(() => {
    setRecordingId(null);
  }, [query]);

  const needle = query.trim().toLowerCase();
  const commands = needle
    ? DEFAULT_SHORTCUT_COMMANDS.filter((command) =>
        `${command.labelKey} ${t(command.labelKey)} ${command.categoryKey} ${t(command.categoryKey)}`
          .toLowerCase()
          .includes(needle),
      )
    : DEFAULT_SHORTCUT_COMMANDS;
  const crossScopeDuplicates = findCrossScopeDuplicates(
    DEFAULT_SHORTCUT_COMMANDS,
    overrides,
  );
  const hasOverrides = Object.keys(overrides).length > 0;

  function duplicateHint(commandId: string): string | null {
    const otherScopes = new Set<ShortcutScope>();
    for (const duplicate of crossScopeDuplicates) {
      if (!duplicate.entries.some((entry) => entry.id === commandId)) continue;
      for (const entry of duplicate.entries) {
        if (entry.id !== commandId) otherScopes.add(entry.scope);
      }
    }
    if (otherScopes.size === 0) return null;
    return t("跨作用域重复：{scopes}（内层作用域优先）", {
      scopes: [...otherScopes].map((scope) => t(SCOPE_LABELS[scope])).join(", "),
    });
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-medium">{t("快捷键")}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("为每个命令录制新的组合键；同一作用域内不允许重复。")}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={searchRef}
          aria-label={t("搜索快捷键")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索快捷键")}
          className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs outline-none"
        />
        <button
          ref={resetAllRef}
          type="button"
          onClick={() => setConfirmingResetAll(true)}
          disabled={!hasOverrides || confirmingResetAll}
          className="rounded-md border border-destructive/40 px-3 py-1 text-xs text-destructive disabled:opacity-50"
        >
          {t("恢复全部默认")}
        </button>
        {confirmingResetAll ? (
          <span className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-xs text-destructive">
            <span role="alert">{t("确认恢复全部默认？")}</span>
            <button
              type="button"
              onClick={() => {
                returnFocusRef.current = "search";
                setConfirmingResetAll(false);
                setConflict(null);
                resetAll();
              }}
              className="rounded-md border border-destructive/40 px-2 py-0.5"
            >
              {t("确认")}
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => {
                returnFocusRef.current = "trigger";
                setConfirmingResetAll(false);
              }}
              className="rounded-md border border-border px-2 py-0.5 text-foreground"
            >
              {t("取消")}
            </button>
          </span>
        ) : null}
      </div>

      <ul aria-label={t("快捷键")} className="space-y-2">
        {commands.map((command) => {
          const override = overrides[command.id];
          const bindings = effectiveBindings(command, overrides);
          const hasOverride = Object.hasOwn(overrides, command.id);
          const recording = recordingId === command.id;
          const status =
            override === undefined
              ? t("默认")
              : bindings.length === 0
                ? t("未绑定")
                : t("已修改");
          const hint = duplicateHint(command.id);
          return (
            <li
              key={command.id}
              data-command-id={command.id}
              className="rounded-lg border border-border p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{t(command.labelKey)}</p>
                  <p className="text-xs text-muted-foreground">
                    {t(command.categoryKey)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {bindings.length > 0 ? (
                    <span
                      aria-keyshortcuts={bindings.map(ariaBinding).join(" ")}
                      className="rounded border border-border bg-background/60 px-2 py-0.5 font-mono text-xs"
                    >
                      {bindings.map(formatBinding).join(" / ")}
                    </span>
                  ) : null}
                  <span className="text-xs text-muted-foreground">{status}</span>
                  <button
                    type="button"
                    aria-pressed={recording}
                    onClick={() => {
                      setConflict(null);
                      setRecordingId(recording ? null : command.id);
                    }}
                    className={`rounded-md border px-2 py-1 text-xs ${
                      recording
                        ? "border-primary bg-accent text-accent-foreground"
                        : "border-border hover:text-foreground"
                    }`}
                  >
                    {recording ? t("正在录制…") : t("录制")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConflict(null);
                      setRecordingId(null);
                      resetBinding(command.id);
                    }}
                    disabled={!hasOverride}
                    className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    {t("恢复默认")}
                  </button>
                </div>
              </div>

              {recording ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("按 Escape 取消")}
                </p>
              ) : null}

              {conflict?.commandId === command.id ? (
                <div
                  role="alert"
                  className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive"
                >
                  <span>
                    {t("与 {name} 冲突，要替换吗？", {
                      name: conflict.occupants
                        .map((occupant) => t(occupant.labelKey))
                        .join("、"),
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => submit(command.id, conflict.bindings, true)}
                    className="rounded-md border border-destructive/40 px-2 py-0.5"
                  >
                    {t("替换")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConflict(null)}
                    className="rounded-md border border-border px-2 py-0.5 text-foreground"
                  >
                    {t("取消")}
                  </button>
                </div>
              ) : null}

              {hint ? (
                <p className="mt-2 text-xs text-muted-foreground">{hint}</p>
              ) : null}
            </li>
          );
        })}
      </ul>

      {commands.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("没有匹配的快捷键")}
        </p>
      ) : null}
    </div>
  );
}
