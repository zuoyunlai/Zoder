import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ShortcutProvider } from "./ShortcutProvider";
import { resetAll } from "./store";
import type { ShortcutCommand } from "./types";

/**
 * Architecture guard for the dispatcher budget (PRODUCT.md NFR-001 / AC-014 / SC-003):
 * 1000 dispatches through the single window listener must stay well inside 50ms at p95,
 * and unmatched keys must never reach preventDefault.
 *
 * This is a regression fence, not a micro-benchmark: the harness is jsdom with one
 * registered command, so the absolute numbers are far below a real WebView2 frame.
 * The threshold only fails if dispatch stops being a synchronous, allocation-light scan
 * (e.g. a listener per command, or work pushed into dispatch). Never skip it by
 * environment variable or `it.skip`; fix the regression instead.
 */
const DISPATCHES = 1000;
// Ascending sort of the 1000 samples, then index floor(0.95 * 1000) = 950 -- the 951st
// sample. Exactly the top 49 samples (951..999) may exceed the p95 sample.
const P95_INDEX = Math.floor(0.95 * DISPATCHES);
const P95_BUDGET_MS = 50;

function paletteCommand(run: () => void): ShortcutCommand {
  return {
    id: "palette.open",
    labelKey: "命令面板",
    categoryKey: "通用",
    defaultBindings: [{ key: "k", ctrl: true }],
    scope: "global",
    run,
  };
}

/** A fresh manual event per dispatch, so `defaultPrevented` is observable afterwards. */
function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

function renderPalette(run: () => void): void {
  render(
    <ShortcutProvider commands={[paletteCommand(run)]}>
      <div />
    </ShortcutProvider>,
  );
}

describe("dispatch timing budget", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    resetAll();
    vi.restoreAllMocks();
  });

  it("keeps 1000 matched dispatches under the p95 budget", () => {
    const run = vi.fn();
    renderPalette(run);

    const samples: number[] = [];
    let prevented = 0;
    for (let index = 0; index < DISPATCHES; index += 1) {
      const event = keydown({ key: "k", ctrlKey: true });
      const start = performance.now();
      window.dispatchEvent(event);
      samples.push(performance.now() - start);
      // Read outside the measured window: only the handler's own cost is timed.
      if (event.defaultPrevented) prevented += 1;
    }

    // A matched binding runs once per dispatch and claims the key (NFR-001 match side).
    expect(run).toHaveBeenCalledTimes(DISPATCHES);
    expect(prevented).toBe(DISPATCHES);

    const sorted = [...samples].sort((left, right) => left - right);
    const p95 = sorted[P95_INDEX];
    const max = sorted[sorted.length - 1];
    expect(
      p95,
      `p95 ${p95.toFixed(3)}ms, max ${max.toFixed(3)}ms over ${DISPATCHES} dispatches`,
    ).toBeLessThan(P95_BUDGET_MS);
  });

  it("prevents the default action zero times for 1000 unmatched keys", () => {
    const run = vi.fn();
    renderPalette(run);

    let prevented = 0;
    for (let index = 0; index < DISPATCHES; index += 1) {
      const event = keydown({ key: "a" });
      window.dispatchEvent(event);
      if (event.defaultPrevented) prevented += 1;
    }

    // SC-003: typing must survive; no state update, no preventDefault, no run.
    expect(prevented).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });
});
