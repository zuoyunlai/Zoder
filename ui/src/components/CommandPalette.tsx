import { useEffect, useMemo, useRef, useState } from "react";
import {
  useCapability,
  type Availability,
  type CapabilityId,
} from "../backendCapabilities";
import { useT } from "../i18n";
import { createVersionedStorage } from "../settings/schema";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

export interface CommandHandoff {
  label: string;
  commandId?: string;
  prompt?: string;
  send?: boolean;
}

export interface Command {
  id: string;
  title: string;
  keywords?: string[];
  section: string;
  handoffs?: CommandHandoff[];
  /** Hidden while the active backend answers `off` for this family. */
  capability?: CapabilityId;
  /** Formatted key hint, e.g. "Ctrl+K"; absent when the command has no binding. */
  shortcut?: string;
  /** Lowercase `shortcut`, so typing "ctrl+k" matches the command (AC-008). */
  shortcutSearch?: string;
  /** Availability gate; a `false` answer hides the row instead of running it (FR-012). */
  isEnabled?: () => boolean;
  run: () => void | Promise<void>;
}

interface CommandPaletteProps {
  open: boolean;
  commands: Command[];
  onClose: () => void;
  onCommandRun?: (command: Command) => void;
}

const RECENT_KEY = "zoder.commandRecency";

function parseRecent(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

const recentStorage = createVersionedStorage({
  key: RECENT_KEY,
  version: 1,
  empty: () => [],
  parse: parseRecent,
});

function loadRecent(): string[] {
  return recentStorage.load();
}

function saveRecent(ids: string[]) {
  recentStorage.save(ids.slice(0, 5));
}

function recentRank(recent: string[], id: string): number {
  const index = recent.indexOf(id);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

export function CommandPalette({
  open,
  commands,
  onClose,
  onCommandRun,
}: CommandPaletteProps) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: onClose,
    isEnabled: () => open,
    passthrough: ["palette.open"],
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    restoreRef.current = previous instanceof HTMLElement ? previous : null;
    setQuery("");
    setActive(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      const target = restoreRef.current;
      restoreRef.current = null;
      if (target?.isConnected) target.focus();
    };
  }, [open]);

  const recent = useMemo(loadRecent, [open]);

  // Hooks must run in a stable order, so palette-gateable families get one
  // explicit `useCapability` call each — never a loop over `commands`. Only
  // `sessionOps` is tagged today; a new tag needs one more line here.
  const sessionOps = useCapability("sessionOps");
  const capabilityAvailability = useMemo<
    Partial<Record<CapabilityId, Availability>>
  >(() => ({ sessionOps }), [sessionOps]);

  const filtered = useMemo(() => {
    // Availability first (FR-012/AC-012): a disabled row is offered nowhere — not in the
    // empty-query list and not in search results. Read at render time so the gate can flip.
    const available = commands.filter(
      (command) => command.isEnabled?.() !== false,
    );
    const needle = query.trim().toLowerCase();
    return available
      .filter((command) => {
        if (command.capability !== undefined) {
          if (capabilityAvailability[command.capability] === "off") {
            return false;
          }
        }
        if (!needle) return true;
        const haystack =
          `${command.title} ${t(command.title)} ${command.section} ${t(command.section)} ${(command.keywords ?? []).join(" ")} ${command.shortcut ?? ""} ${command.shortcutSearch ?? ""}`.toLowerCase();
        return haystack.includes(needle);
      })
      .sort(
        (left, right) =>
          recentRank(recent, left.id) - recentRank(recent, right.id),
      );
  }, [capabilityAvailability, commands, query, recent, t]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  // A gate flip can shrink the list without a query change; clamp so Enter still
  // targets a visible row instead of waiting for the next arrow key.
  useEffect(() => {
    setActive((index) => (index < filtered.length ? index : 0));
  }, [filtered.length]);

  if (!open) {
    return null;
  }

  function run(command: Command) {
    saveRecent([command.id, ...loadRecent().filter((id) => id !== command.id)]);
    // Run before closing: a toggling command (palette.open) must see the palette
    // still open, so selecting it closes the overlay exactly like Ctrl+K.
    void command.run();
    onClose();
    onCommandRun?.(command);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(filtered.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      const command = filtered[active];
      if (command) {
        event.preventDefault();
        run(command);
      }
    }
  }

  return (
    <div
      className="app-overlay fixed inset-0 z-50 flex justify-center pt-24"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={t("命令面板")}
        onClick={(event) => event.stopPropagation()}
        className="app-dialog h-fit w-[36rem] max-w-[90vw] overflow-hidden rounded-2xl"
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("输入命令…")}
          aria-label={t("搜索命令")}
          className="w-full border-b border-border bg-background px-4 py-3 text-sm outline-none"
        />
        <ul role="listbox" className="max-h-80 overflow-y-auto py-1">
          {filtered.map((command, index) => (
            <li
              key={command.id}
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              onClick={() => run(command)}
              className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-2 text-sm ${
                index === active ? "bg-muted" : ""
              }`}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate">{t(command.title)}</span>
                {command.shortcut ? (
                  <kbd className="shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {command.shortcut}
                  </kbd>
                ) : null}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {t(command.section)}
              </span>
            </li>
          ))}
          {filtered.length === 0 ? (
            <li className="px-4 py-2 text-xs text-muted-foreground">
              {t("未找到命令")}
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  );
}
