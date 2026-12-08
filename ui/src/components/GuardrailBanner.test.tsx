import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GuardrailBanner } from "./GuardrailBanner";
import type { GuardrailWarning } from "../guardrails";

const contextWarning: GuardrailWarning[] = [
  { kind: "context-critical", severity: "critical" },
];

const sessionWarning: GuardrailWarning[] = [
  { kind: "session-budget", severity: "warning" },
];

const turnWarning: GuardrailWarning[] = [
  { kind: "turn-budget", severity: "critical" },
];

afterEach(cleanup);

function renderBanner(
  warnings: GuardrailWarning[],
  overrides: Partial<Parameters<typeof GuardrailBanner>[0]> = {},
) {
  const onCompact = vi.fn();
  const onNewSession = vi.fn();
  const onDismiss = vi.fn();
  render(
    <GuardrailBanner
      warnings={warnings}
      contextPercent={72}
      sessionCostUsd={1.2}
      turnCostUsd={0.8}
      sessionBudgetUsd={1}
      turnBudgetUsd={0.5}
      onCompact={onCompact}
      onNewSession={onNewSession}
      onDismiss={onDismiss}
      {...overrides}
    />,
  );
  return { onCompact, onNewSession, onDismiss };
}

describe("GuardrailBanner", () => {
  it("renders the context warning and its actions", () => {
    const callbacks = renderBanner(contextWarning);

    expect(screen.getByText(/上下文已用 72%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "压缩上下文" }));
    expect(callbacks.onCompact).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    expect(callbacks.onNewSession).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(callbacks.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders a session budget warning with estimated costs", () => {
    renderBanner(sessionWarning, { estimated: true });

    expect(
      screen.getByText(/本会话成本 \$1\.20，已达预算 \$1\.00/),
    ).toBeInTheDocument();
    expect(screen.getByText(/估算/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "压缩上下文" }),
    ).not.toBeInTheDocument();
  });

  it("renders a turn budget warning", () => {
    renderBanner(turnWarning);

    expect(
      screen.getByText(/本轮成本 \$0\.80，已达单轮预算 \$0\.50/),
    ).toBeInTheDocument();
  });

  it("renders nothing without warnings", () => {
    const { container } = render(
      <GuardrailBanner
        warnings={[]}
        contextPercent={null}
        sessionCostUsd={null}
        turnCostUsd={null}
        sessionBudgetUsd={null}
        turnBudgetUsd={null}
        onCompact={() => {}}
        onNewSession={() => {}}
        onDismiss={() => {}}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
