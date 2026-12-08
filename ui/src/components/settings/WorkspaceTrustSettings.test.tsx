import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { listMock, setMock } = vi.hoisted(() => ({
  listMock: vi.fn<() => Promise<unknown>>(),
  setMock: vi.fn<(workspace: string, trusted: boolean) => Promise<void>>(),
}));

vi.mock("../../workspaceTrust", () => ({
  listWorkspaceTrust: listMock,
  setWorkspaceTrust: setMock,
}));

import { WorkspaceTrustSettings } from "./WorkspaceTrustSettings";
import { useAppStore } from "../../state/store";

describe("WorkspaceTrustSettings", () => {
  beforeEach(() => {
    listMock.mockReset();
    setMock.mockReset();
    setMock.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it("lists entries with their trust status", async () => {
    listMock.mockResolvedValue([
      { path: "D:\\repo", trust: "untrusted" },
      { path: "D:\\other", trust: "trusted" },
    ]);

    render(<WorkspaceTrustSettings />);

    expect(await screen.findByText("D:\\repo")).toBeInTheDocument();
    expect(screen.getByText("D:\\other")).toBeInTheDocument();
    expect(screen.getByText("未信任")).toBeInTheDocument();
    expect(screen.getByText("已信任")).toBeInTheDocument();
  });

  it("trusts an untrusted entry and reloads", async () => {
    listMock.mockResolvedValue([{ path: "D:\\repo", trust: "untrusted" }]);

    render(<WorkspaceTrustSettings />);

    expect(await screen.findByText("D:\\repo")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "信任" }));

    await waitFor(() =>
      expect(setMock).toHaveBeenCalledWith("D:\\repo", true),
    );
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });

  it("untrusts a trusted entry and reloads", async () => {
    listMock.mockResolvedValue([{ path: "D:\\repo", trust: "trusted" }]);

    render(<WorkspaceTrustSettings />);

    expect(await screen.findByText("D:\\repo")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "不信任" }));

    await waitFor(() =>
      expect(setMock).toHaveBeenCalledWith("D:\\repo", false),
    );
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });

  it("refreshes the current workspace trust after a toggle", async () => {
    listMock.mockResolvedValue([{ path: "D:\\repo", trust: "untrusted" }]);
    const refreshMock = vi.fn().mockResolvedValue(undefined);
    const original = useAppStore.getState().refreshWorkspaceTrust;
    useAppStore.setState({ refreshWorkspaceTrust: refreshMock });
    try {
      render(<WorkspaceTrustSettings />);

      expect(await screen.findByText("D:\\repo")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "信任" }));

      await waitFor(() =>
        expect(setMock).toHaveBeenCalledWith("D:\\repo", true),
      );
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    } finally {
      useAppStore.setState({ refreshWorkspaceTrust: original });
    }
  });

  it("disables a row's button while the write is in flight", async () => {
    listMock.mockResolvedValue([{ path: "D:\\repo", trust: "untrusted" }]);
    let resolveWrite: (() => void) | undefined;
    setMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    render(<WorkspaceTrustSettings />);

    expect(await screen.findByText("D:\\repo")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "信任" });
    fireEvent.click(button);
    expect(button).toBeDisabled();

    resolveWrite?.();
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("shows an empty state when there are no entries", async () => {
    listMock.mockResolvedValue([]);

    render(<WorkspaceTrustSettings />);

    expect(
      await screen.findByText("还没有工作区信任记录。"),
    ).toBeInTheDocument();
  });

  it("shows an error state when loading fails", async () => {
    listMock.mockRejectedValue(new Error("boom"));

    render(<WorkspaceTrustSettings />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("加载失败：boom");
  });
});
