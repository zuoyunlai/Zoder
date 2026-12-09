import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  isTauriMock: vi.fn<() => boolean>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import {
  checkpointTurn,
  finishTurn,
  markSnapshotRaced,
  planUndo,
  snapshotsAvailable,
  undoSnapshot,
  warmSnapshots,
} from "./snapshots";

describe("snapshots", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(true);
  });

  it("skips snapshots outside the desktop app", async () => {
    isTauriMock.mockReturnValue(false);
    expect(await checkpointTurn("w", "s")).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("starts and finishes a checkpoint", async () => {
    invokeMock.mockResolvedValueOnce("cp1");
    expect(await checkpointTurn("w", "s")).toBe("cp1");
    expect(invokeMock).toHaveBeenCalledWith("snapshot_checkpoint", {
      workspace: "w",
      sessionId: "s",
    });

    await finishTurn("w", "s", "cp1");
    expect(invokeMock).toHaveBeenCalledWith("snapshot_finish", {
      workspace: "w",
      sessionId: "s",
      checkpointId: "cp1",
    });
  });

  it("treats checkpoint failures as unavailable", async () => {
    invokeMock.mockRejectedValueOnce(new Error("no git"));
    expect(await checkpointTurn("w", "s")).toBeNull();
  });

  it("plans and applies an undo", async () => {
    invokeMock.mockResolvedValueOnce({ checkpointId: "cp1", files: [] });
    await planUndo("w", "s");
    expect(invokeMock).toHaveBeenCalledWith("snapshot_plan_undo", {
      workspace: "w",
      sessionId: "s",
    });

    invokeMock.mockResolvedValueOnce({ restored: 1, kept: 0 });
    await undoSnapshot("w", "s", true);
    expect(invokeMock).toHaveBeenCalledWith("snapshot_undo", {
      workspace: "w",
      sessionId: "s",
      force: true,
    });
  });

  it("reports availability from the backend", async () => {
    invokeMock.mockResolvedValueOnce({ available: true });
    expect(await snapshotsAvailable("w")).toBe(true);
    invokeMock.mockRejectedValueOnce(new Error("boom"));
    expect(await snapshotsAvailable("w")).toBe(false);
  });

  it("marks raced checkpoints and warms the store", async () => {
    await markSnapshotRaced("w", "s", "cp1");
    expect(invokeMock).toHaveBeenCalledWith("snapshot_mark_raced", {
      workspace: "w",
      sessionId: "s",
      checkpointId: "cp1",
    });

    await warmSnapshots("w");
    expect(invokeMock).toHaveBeenCalledWith("snapshot_warm", {
      workspace: "w",
    });
  });

  it("never lets raced or warmup failures break the turn", async () => {
    invokeMock.mockRejectedValueOnce(new Error("boom"));
    await markSnapshotRaced("w", "s", "cp1");
    invokeMock.mockRejectedValueOnce(new Error("boom"));
    await warmSnapshots("w");
  });
});
