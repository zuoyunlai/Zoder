export type ShortcutScope =
  | "global"
  | "dialog"
  | "terminal"
  | "chat"
  | "input"
  | "fileTree";

/** Normalized key event: lowercased `event.key` for letters, e.g. "n", ",", "ArrowUp", "F2". */
export interface ShortcutBinding {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** Per-command binding override; `null` means unbound, absent means default bindings. */
export type BindingOverrides = Record<string, ShortcutBinding[] | null>;

/** Static, serializable metadata for one command; contains no behaviour. */
export interface ShortcutCommandMeta {
  /** kebab/dot id matching FR-001 (`^[a-z][a-z0-9.-]*$`); same value as the palette Command.id. */
  id: string;
  /** i18n source string (Chinese) used with `t()`; not a translation key namespace. */
  labelKey: string;
  /** i18n source string (Chinese) for the settings/palette category. */
  categoryKey: string;
  defaultBindings: ShortcutBinding[];
  scope: ShortcutScope;
  /** Non-terminal only: command may fire while focus is in an input/textarea/contenteditable. */
  allowInInput?: boolean;
  /** Only terminal-scope commands set this. */
  allowInTerminal?: boolean;
}

/** Runtime command: metadata plus the action and availability gate bound by useAppCommands / scope owners. */
export interface ShortcutCommand extends ShortcutCommandMeta {
  isEnabled?: () => boolean;
  run: () => void | Promise<void>;
}

/** Declaration order only, not resolution priority; priority belongs to the dispatcher in T005. */
export const SHORTCUT_SCOPES: readonly ShortcutScope[] = [
  "global",
  "dialog",
  "terminal",
  "chat",
  "input",
  "fileTree",
];
