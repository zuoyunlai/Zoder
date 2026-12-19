import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteThread,
  emptyThreadsFile,
  listThreads,
  setThreadBinding,
  upsertThread,
  type ThreadsFile,
  type ZoderThread,
} from "./threads";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  isTauri: () => true,
}));

const SAMPLE: ZoderThread = {
  threadId: "t1",
  backendId: "bundled",
  workspace: "C:\\work",
  workspaceScope: "local",
  hostId: "local",
  title: "Sample",
  relation: "main",
  createdAt: "1",
  updatedAt: "1",
};

describe("threads bridge (P0 T007)", () => {
  beforeEach(() => invokeMock.mockReset());

  it("maps every command to the Rust thread_store command", async () => {
    const file: ThreadsFile = { version: 1, threads: [SAMPLE] };
    invokeMock.mockResolvedValue(file);
    await expect(listThreads()).resolves.toEqual(file);
    await expect(upsertThread(SAMPLE)).resolves.toEqual(file);
    await expect(setThreadBinding("t1", "sess-1")).resolves.toEqual(file);
    await expect(deleteThread("t1")).resolves.toEqual(file);

    expect(invokeMock.mock.calls).toEqual([
      ["thread_list"],
      ["thread_upsert", { thread: SAMPLE }],
      ["thread_set_binding", { threadId: "t1", acpSessionId: "sess-1" }],
      ["thread_delete", { threadId: "t1" }],
    ]);
  });

  it("has a versioned empty shape for non-Tauri environments", () => {
    expect(emptyThreadsFile()).toEqual({ version: 1, threads: [] });
  });
});
