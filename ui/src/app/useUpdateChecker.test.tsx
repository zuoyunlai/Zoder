import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => {
    throw new Error("preview manifest missing");
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: async () => "0.3.1",
}));

import { setUpdateChannel } from "../preferences";
import { useUpdateChecker } from "./useUpdateChecker";

beforeEach(() => {
  window.localStorage.clear();
  mocks.invoke.mockClear();
  setUpdateChannel("preview");
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setUpdateChannel("stable");
});

describe("useUpdateChecker", () => {
  it("does not report or write cooldown when the preview check fails", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const { result } = renderHook(() => useUpdateChecker());

    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current).toBeNull();
    expect(window.localStorage.getItem("zoder.updateCheckedAt")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
