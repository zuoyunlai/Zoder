import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(async () => undefined),
}));

import { WorkspaceTrustBannerGate } from "./WorkspaceTrustBannerGate";
import { useAppStore } from "../state/store";

function renderGate() {
  return render(
    <WorkspaceTrustBannerGate onTrust={vi.fn()} onExplain={vi.fn()} />,
  );
}

describe("WorkspaceTrustBannerGate", () => {
  beforeEach(() => {
    useAppStore.setState({
      workspace: "D:\\repo",
      workspaceTrust: "unknown",
      workspaceTrustLoaded: false,
      workspaceTrustPrompt: null,
    });
  });

  afterEach(cleanup);

  it("does not render the banner before the trust status loads", () => {
    renderGate();

    expect(screen.queryByText(/此工作区未被信任/)).not.toBeInTheDocument();
  });

  it("does not render the banner for a trusted workspace after refresh", () => {
    useAppStore.setState({
      workspaceTrust: "trusted",
      workspaceTrustLoaded: true,
    });

    renderGate();

    expect(screen.queryByText(/此工作区未被信任/)).not.toBeInTheDocument();
  });

  it("renders the banner for an untrusted workspace after refresh", () => {
    useAppStore.setState({
      workspaceTrust: "untrusted",
      workspaceTrustLoaded: true,
    });

    renderGate();

    expect(screen.getByText(/此工作区未被信任/)).toBeInTheDocument();
  });
});
