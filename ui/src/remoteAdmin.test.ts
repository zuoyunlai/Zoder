import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => true,
}));

import { scopedListDir } from "./remoteAdmin";

function commands(): string[] {
  return invoke.mock.calls.map(([name]) => String(name));
}

describe("scopedListDir", () => {
  beforeEach(() => invoke.mockReset());

  it("lists through the remote command when a browse is authorised", async () => {
    invoke.mockResolvedValue({
      path: "/srv/proj",
      entries: [
        {
          name: "main.rs",
          path: "/srv/proj/src/main.rs",
          longname: "-rw-r--r--",
          isDir: false,
          size: 12,
          mtimeMs: 1,
        },
      ],
      truncated: true,
    });

    const listing = await scopedListDir("p1", "/srv/proj", "src");

    expect(invoke).toHaveBeenCalledWith("remote_fs_list", {
      profileId: "p1",
      path: "src",
    });
    expect(commands()).not.toContain("list_workspace_dir");
    expect(listing.truncated).toBe(true);
  });

  it("hands the backend's own path back unchanged", async () => {
    // The tree feeds `entry.path` into the next request. Any join or normalization
    // here would silently change which directory the backend resolves.
    invoke.mockResolvedValue({
      path: "/srv/proj",
      entries: [
        {
          name: "a.txt",
          path: "/srv/proj/nested/a.txt",
          longname: "",
          isDir: false,
          size: 1,
          mtimeMs: null,
        },
      ],
      truncated: false,
    });

    const listing = await scopedListDir("p1", "/srv/proj", "");
    expect(listing.entries).toEqual([
      { name: "a.txt", path: "/srv/proj/nested/a.txt", isDir: false },
    ]);
  });

  it("lists through the local command when no browse is authorised", async () => {
    invoke.mockResolvedValue([
      { name: "README.md", path: "README.md", isDir: false },
    ]);

    const listing = await scopedListDir(null, "C:/proj", "");

    expect(invoke).toHaveBeenCalledWith("list_workspace_dir", {
      workspace: "C:/proj",
      relative: "",
    });
    expect(commands()).not.toContain("remote_fs_list");
    expect(listing).toEqual({
      entries: [{ name: "README.md", path: "README.md", isDir: false }],
      truncated: false,
    });
  });
});
