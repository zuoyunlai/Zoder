import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkspaceTrustBanner } from "./WorkspaceTrustBanner";

describe("WorkspaceTrustBanner", () => {
  afterEach(cleanup);

  it("warns that project content is not loaded", () => {
    render(
      <WorkspaceTrustBanner
        workspace="D:\\repo"
        trust="untrusted"
        onTrust={vi.fn()}
        onExplain={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        "此工作区未被信任：AGENTS.md、项目技能、hooks、插件与 MCP 不会加载。",
      ),
    ).toBeInTheDocument();
  });

  it("offers trust and explain actions", () => {
    const onTrust = vi.fn();
    const onExplain = vi.fn();
    render(
      <WorkspaceTrustBanner
        workspace="D:\\repo"
        trust="untrusted"
        onTrust={onTrust}
        onExplain={onExplain}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "信任此工作区" }));
    expect(onTrust).toHaveBeenCalled();
    expect(onExplain).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "查看说明" }));
    expect(onExplain).toHaveBeenCalled();
  });

  it("shows for an unknown trust status", () => {
    render(
      <WorkspaceTrustBanner
        workspace="D:\\repo"
        trust="unknown"
        onTrust={vi.fn()}
        onExplain={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "信任此工作区" })).toBeInTheDocument();
  });

  it("renders nothing when trusted", () => {
    render(
      <WorkspaceTrustBanner
        workspace="D:\\repo"
        trust="trusted"
        onTrust={vi.fn()}
        onExplain={vi.fn()}
      />,
    );

    expect(screen.queryByText(/此工作区未被信任/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "信任此工作区" }),
    ).not.toBeInTheDocument();
  });
});
