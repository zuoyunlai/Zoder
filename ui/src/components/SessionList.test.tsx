import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { SessionList } from "./SessionList";

const sessions = [
  { sessionId: "s1", cwd: "C:\\", title: "One", updatedAt: "2026-12-03" },
  { sessionId: "s2", cwd: "C:\\", title: "Two", updatedAt: "2026-12-02" },
] as SessionInfo[];

describe("SessionList", () => {
  afterEach(cleanup);

  it("renders sessions and opens the clicked one", () => {
    const onOpen = vi.fn();
    render(
      <SessionList
        sessions={sessions}
        currentId="s1"
        onOpen={onOpen}
        onNew={() => {}}
      />,
    );

    expect(screen.getByText("One")).toBeInTheDocument();
    expect(screen.getByText("Two")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Two"));
    expect(onOpen).toHaveBeenCalledWith("s2");
  });

  it("starts a new session from the toolbar", () => {
    const onNew = vi.fn();
    render(
      <SessionList
        sessions={sessions}
        currentId={null}
        onOpen={() => {}}
        onNew={onNew}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    expect(onNew).toHaveBeenCalled();
  });
});
