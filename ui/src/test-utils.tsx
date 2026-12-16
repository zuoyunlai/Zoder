import { render as rtlRender } from "@testing-library/react";
import type { ReactElement } from "react";
import { ShortcutProvider } from "./shortcuts/ShortcutProvider";
import type { ShortcutCommand } from "./shortcuts/types";

export function renderWithShortcuts(
  ui: ReactElement,
  commands: ShortcutCommand[] = [],
) {
  const wrap = (child: ReactElement) => (
    <ShortcutProvider commands={commands}>{child}</ShortcutProvider>
  );
  const view = rtlRender(wrap(ui));
  return {
    ...view,
    rerender(next: ReactElement) {
      view.rerender(wrap(next));
    },
  };
}
