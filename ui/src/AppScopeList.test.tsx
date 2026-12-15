import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import App from "./App";
import { useAppStore } from "./state/store";

interface SeedProject {
  id: string;
  name: string;
  path: string;
}

interface Seed {
  projects: SeedProject[];
  archived: string[];
  workspace: string;
  sessions?: SessionInfo[];
}

/**
 * The scope-sensitive surface of `App.tsx`'s unarchive/visible-list flow
 * (`App.tsx:1696`, `:1698`, `:1704`, `:1716`, `:1719`).
 *
 * Every case seeds one input twice - once with the store's `workspaceScope` at
 * `local`, once at `remote` - and asserts that the two scopes produce
 * *different* observable results. The two spellings of every compared path
 * differ only in case, since that is the only situation in which the local
 * folding rule (`ui/src/workspace.ts:51-65`) and the remote pass-through rule
 * can disagree at all: local lowercases and folds `/` to `\`, remote returns
 * the path verbatim.
 *
 * These assertions pin the E16 ruling in docs/specs/remote-workspace/TECH.md:
 * remote scope compares paths byte-for-byte (no case or slash folding), while
 * local scope keeps the existing Windows folding rule.
 */

/** `c:\srv\proj` - the spelling the local folding rule produces. */
const FOLDED = "c:\\srv\\proj";
/** `C:\srv\Proj` - the same directory, spelled with a different case. */
const CASED = "C:\\srv\\Proj";
/** `c:\srv\alpha` - the folded spelling of the session case below. */
const ALPHA = "c:\\srv\\alpha";
/** `C:\srv\Alpha` - the cased twin of `ALPHA`. */
const CASED_ALPHA = "C:\\srv\\Alpha";

/** Reads a `createVersionedStorage` collection out of localStorage. */
function readCollection(key: string): unknown[] {
  const raw = window.localStorage.getItem(key);
  if (!raw) return [];
  const parsed = JSON.parse(raw) as { value?: unknown[] };
  return Array.isArray(parsed.value) ? parsed.value : [];
}

function storedProjectPaths(): string[] {
  return (readCollection("zoder.projects") as SeedProject[]).map(
    (project) => project.path,
  );
}

function storedArchivedPaths(): string[] {
  return readCollection("zoder.archivedWorkspaces") as string[];
}

function mountApp(scope: "local" | "remote", seed: Seed) {
  cleanup();
  window.localStorage.clear();
  window.localStorage.setItem(
    "zoder.projects",
    JSON.stringify({ version: 1, value: seed.projects }),
  );
  window.localStorage.setItem(
    "zoder.archivedWorkspaces",
    JSON.stringify({ version: 1, value: seed.archived }),
  );
  useAppStore.setState({
    workspaceScope: scope,
    workspace: seed.workspace,
    sessions: seed.sessions ?? ([] as SessionInfo[]),
    currentId: null,
    // The backend handshake is irrelevant to the archive flow and only adds
    // background retries; the store itself stays the real one.
    init: async () => {},
  });
  return render(<App />);
}

/** Opens the archive manager through the sidebar's "已归档" entry. */
function openArchiveManager() {
  fireEvent.click(screen.getByText("已归档"));
}

/** Restores the archived workspace row that carries the given name. */
function restoreWorkspace(name: string) {
  openArchiveManager();
  fireEvent.click(screen.getByLabelText(`恢复工作区 ${name}`));
}

describe("App unarchive/visible-list workspace scope sensitivity", () => {
  beforeEach(() => {
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: () => true,
    });
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("min-width: 800px"),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /**
   * `App.tsx:1696` - the key the unarchive action computes from the restored
   * path. The archive holds two spellings of one directory, `c:\srv\proj` and
   * `C:\srv\Proj`, and the restored row is the cased one. Locally both
   * spellings fold onto one key, so the row takes the whole archive with it;
   * remotely the two spellings are two entries and only the restored one goes.
   */
  it("keeps the restored path's own scope on the unarchive key", () => {
    const seed: Seed = {
      projects: [],
      archived: [CASED, FOLDED],
      workspace: "",
    };

    mountApp("local", seed);
    restoreWorkspace("Proj");
    const localArchived = storedArchivedPaths();

    mountApp("remote", seed);
    restoreWorkspace("Proj");
    const remoteArchived = storedArchivedPaths();

    expect(localArchived).toEqual([]);
    expect(remoteArchived).toEqual([FOLDED]);
    expect(localArchived).not.toEqual(remoteArchived);
  });

  /**
   * `App.tsx:1698` - the scope of the archived entries the unarchive filter
   * compares against the key. The restored row is the already-folded spelling
   * `c:\srv\proj`, so the key at `App.tsx:1696` is the same under both scopes;
   * the only difference comes from the surviving entry `C:\srv\Proj`: locally
   * it folds onto the key and leaves with it, remotely it keeps its own
   * spelling and stays.
   */
  it("keeps the archived entries' scope in the unarchive filter", () => {
    const seed: Seed = {
      projects: [],
      archived: [FOLDED, CASED],
      workspace: "",
    };

    mountApp("local", seed);
    restoreWorkspace("proj");
    const localArchived = storedArchivedPaths();

    mountApp("remote", seed);
    restoreWorkspace("proj");
    const remoteArchived = storedArchivedPaths();

    expect(localArchived).toEqual([]);
    expect(remoteArchived).toEqual([CASED]);
    expect(localArchived).not.toEqual(remoteArchived);
  });

  /**
   * `App.tsx:1704` - the scope of the project paths the unarchive action
   * compares against the key before it re-creates a project. The restored path
   * is `c:\srv\proj` and the only project is its cased twin `C:\srv\Proj`:
   * locally the twin folds onto the restored path and is found, remotely the
   * twin keeps its own spelling and the project list differs between the two
   * scopes.
   *
   * remote 侧结果按 E16 裁决保留（`docs/specs/remote-workspace/TECH.md`
   * 「已知限制与裁决记录」）：remote scope 逐字节比较，不折叠大小写/斜杠。
   */
  it("keeps the project paths' scope on the unarchive project check", () => {
    const seed: Seed = {
      projects: [{ id: "p1", name: "Twin", path: CASED }],
      archived: [FOLDED],
      workspace: "",
    };

    mountApp("local", seed);
    restoreWorkspace("proj");
    const localProjects = storedProjectPaths();

    mountApp("remote", seed);
    restoreWorkspace("proj");
    const remoteProjects = storedProjectPaths();

    expect(localProjects).toEqual([CASED]);
    expect(remoteProjects).toEqual([CASED, FOLDED]);
    expect(localProjects).not.toEqual(remoteProjects);
  });

  /**
   * `App.tsx:1716` - the scope of the project paths the visible-project filter
   * compares against the archived set. The archive holds `c:\srv\proj` and the
   * only project is its cased twin `C:\srv\Proj`: locally the twin folds onto
   * the archived path and leaves the sidebar, remotely it stays visible.
   */
  it("keeps the visible projects on the scope of the archived set", () => {
    const seed: Seed = {
      projects: [{ id: "p1", name: "Proj", path: CASED }],
      archived: [FOLDED],
      workspace: "",
    };

    mountApp("local", seed);
    const localGroup = screen.queryByLabelText("工作区操作 Proj");

    mountApp("remote", seed);
    const remoteGroup = screen.queryByLabelText("工作区操作 Proj");

    expect(localGroup).toBeNull();
    expect(remoteGroup).not.toBeNull();
    expect(localGroup === null).not.toEqual(remoteGroup === null);
  });

  /**
   * `App.tsx:1719` - the scope of the session cwd the visible-session filter
   * compares against the archived set. The archive holds `c:\srv\alpha` and the
   * only session works in its cased twin `C:\srv\Alpha`: locally the session
   * folds onto the archived path and leaves the sidebar, remotely it stays.
   */
  it("keeps the visible sessions on the scope of the archived set", () => {
    const seed: Seed = {
      projects: [],
      archived: [ALPHA],
      workspace: "",
      sessions: [
        {
          sessionId: "s1",
          cwd: CASED_ALPHA,
          title: "Alpha",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };

    mountApp("local", seed);
    const localGroup = screen.queryByLabelText("工作区操作 Alpha");

    mountApp("remote", seed);
    const remoteGroup = screen.queryByLabelText("工作区操作 Alpha");

    expect(localGroup).toBeNull();
    expect(remoteGroup).not.toBeNull();
    expect(localGroup === null).not.toEqual(remoteGroup === null);
  });
});
