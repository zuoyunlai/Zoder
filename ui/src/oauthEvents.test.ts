import { afterEach, describe, expect, it, vi } from "vitest";

const { listenMock, isTauriMock } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  isTauriMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

import { listenForOAuthUrls, OAUTH_EVENT } from "./oauthEvents";

afterEach(() => {
  listenMock.mockReset();
  isTauriMock.mockReturnValue(true);
});

describe("listenForOAuthUrls", () => {
  it("forwards string payloads and ignores others", async () => {
    const handler = vi.fn();
    const unlisten = vi.fn();
    listenMock.mockImplementation(
      async (_event: string, callback: (event: { payload: unknown }) => void) => {
        callback({ payload: "https://example.com/oauth" });
        callback({ payload: 42 });
        return unlisten;
      },
    );

    const dispose = await listenForOAuthUrls(handler);

    expect(listenMock).toHaveBeenCalledWith(OAUTH_EVENT, expect.any(Function));
    expect(handler).toHaveBeenCalledWith("https://example.com/oauth");
    expect(handler).toHaveBeenCalledTimes(1);

    dispose();
    expect(unlisten).toHaveBeenCalled();
  });

  it("does nothing in the browser", async () => {
    isTauriMock.mockReturnValue(false);
    const dispose = await listenForOAuthUrls(vi.fn());
    expect(listenMock).not.toHaveBeenCalled();
    dispose();
  });
});
