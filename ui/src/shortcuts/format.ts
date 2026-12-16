import type { ShortcutBinding } from "./types";

/**
 * Shared by both public formatters so the key display cannot drift. There is no
 * meta field and none is rendered here: Windows-first labels never say Meta/Cmd
 * (FR-006).
 */
function formatWith(
  binding: ShortcutBinding,
  ctrlLabel: "Ctrl" | "Control",
): string {
  const parts: string[] = [];
  if (binding.ctrl === true) parts.push(ctrlLabel);
  if (binding.alt === true) parts.push("Alt");
  if (binding.shift === true) parts.push("Shift");
  parts.push(binding.key.length === 1 ? binding.key.toUpperCase() : binding.key);
  return parts.join("+");
}

/** Human-readable hint, e.g. "Ctrl+Shift+T", "Ctrl+,", "F2". */
export function formatBinding(binding: ShortcutBinding): string {
  return formatWith(binding, "Ctrl");
}

/** `aria-keyshortcuts` syntax, e.g. "Control+Shift+T". */
export function ariaBinding(binding: ShortcutBinding): string {
  return formatWith(binding, "Control");
}

/**
 * Title text for a control bound to a command: `label (Ctrl+K)`.
 * Empty bindings interpolate the caller's localized unbound text: `label (未绑定)`.
 */
export function labeledBindingHint(
  label: string,
  bindings: ShortcutBinding[],
  unbound: string,
): string {
  const combo = bindings.map(formatBinding).join(" / ");
  return `${label} (${combo === "" ? unbound : combo})`;
}
