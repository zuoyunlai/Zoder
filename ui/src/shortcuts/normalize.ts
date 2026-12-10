import type { ShortcutBinding } from "./types";

/** The subset of KeyboardEvent this module reads. Plain objects in tests. */
export interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  altGraphKey?: boolean;
  repeat?: boolean;
}

/**
 * Keys that cannot form a command binding: bare modifiers, the left/right code
 * forms the `event.code` fallback can produce, and "no character" keys.
 */
const NON_COMMAND_KEYS: ReadonlySet<string> = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "Dead",
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
]);

/** Converts a keydown event to a binding; `null` means "not a shortcut". */
export function bindingFromEvent(
  event: KeyboardEventLike,
): ShortcutBinding | null {
  // IME composition and AltGr are typing text, not issuing a command (FR-009).
  if (event.isComposing === true || event.altGraphKey === true) return null;
  // Auto-repeat would re-run the command while a key is held (FR-009).
  if (event.repeat === true) return null;

  // Codes are copied verbatim, not remapped: "KeyN" stays "KeyN", never "n".
  const key = event.key !== "" ? event.key : (event.code ?? "");
  if (key === "" || NON_COMMAND_KEYS.has(key)) return null;

  const binding: ShortcutBinding = {
    // Only single characters are case-folded; "Escape"/"F2"/"ArrowUp" keep their spelling.
    key: key.length === 1 ? key.toLowerCase() : key,
  };
  // metaKey is deliberately dropped, never folded into ctrl: labels are Windows-first
  // (FR-006), so a Meta-only press must not look like Ctrl to the dispatcher.
  if (event.ctrlKey === true) binding.ctrl = true;
  if (event.shiftKey === true) binding.shift = true;
  if (event.altKey === true) binding.alt = true;
  return binding;
}

/** Stable identity for grouping and storage: fixed modifier order, lowercase key. */
export function bindingKey(binding: ShortcutBinding): string {
  const parts: string[] = [];
  if (binding.ctrl === true) parts.push("ctrl");
  if (binding.alt === true) parts.push("alt");
  if (binding.shift === true) parts.push("shift");
  parts.push(binding.key.toLowerCase());
  return parts.join("+");
}
