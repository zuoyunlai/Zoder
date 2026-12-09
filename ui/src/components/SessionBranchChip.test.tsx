import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { SessionBranchChip } from "./SessionBranchChip";
import { recordBranchSeed } from "../branchSeeds";

const sessions = [
  { sessionId: "s2", cwd: "C:\\", title: "Two" },
  {
    sessionId: "s9",
    cwd: "C:\\",
    title: "Two · 分支 1",
    _meta: { parentSessionId: "s2" },
  },
  {
    sessionId: "s10",
    cwd: "C:\\",
    title: "Two · 分支 2",
    _meta: { parentSessionId: "s2" },
  },
] as unknown as SessionInfo[];

describe("SessionBranchChip", () => {
  afterEach(() => {
    localStorage.clear();
    cleanup();
  });

  it("shows the parent and switches to a sibling branch", () => {
    const onOpen = vi.fn();
    render(
      <SessionBranchChip
        session={sessions[1]}
        sessions={sessions}
        onOpen={onOpen}
      />,
    );

    expect(screen.getByText("分支自 Two")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /分支自 Two/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Two · 分支 2" }));

    expect(onOpen).toHaveBeenCalledWith("s10");
  });

  it("shows how many messages a branch inherited", () => {
    recordBranchSeed("s10", 3);
    render(
      <SessionBranchChip
        session={sessions[1]}
        sessions={sessions}
        onOpen={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /分支自 Two/ }));

    expect(screen.getByText("继承 3 条消息")).toBeInTheDocument();
  });

  it("renders the branch menu fixed so the session list cannot clip it", () => {
    render(
      <SessionBranchChip
        session={sessions[1]}
        sessions={sessions}
        onOpen={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /分支自 Two/ }));

    expect(screen.getByRole("menu")).toHaveClass("fixed");
  });

  it("closes the branch menu with Escape", () => {
    render(
      <SessionBranchChip
        session={sessions[1]}
        sessions={sessions}
        onOpen={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /分支自 Two/ }));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("renders nothing without a parent", () => {
    const { container } = render(
      <SessionBranchChip
        session={sessions[0]}
        sessions={sessions}
        onOpen={() => {}}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
