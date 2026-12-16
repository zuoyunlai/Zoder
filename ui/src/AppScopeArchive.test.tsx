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
}

/**
 * The scope-sensitive surface of `App.tsx`'s archive/delete flow.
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
const LOWER = "c:\\srv\\proj";
/** `C:\srv\proj` - the same directory, spelled the way a host reports it. */
const UPPER = "C:\\srv\\proj";
/** `C:\srv\Proj` - the same directory again, with a cased last segment. */
const UPPER_SEGMENT = "C:\\srv\\Proj";
/** `c:\srv\other` - a second, unrelated directory. */
const OTHER = "c:\\srv\\other";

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

const confirmCalls: string[] = [];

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
    sessions: [] as SessionInfo[],
    currentId: null,
    // The backend handshake is irrelevant to the archive/delete flow and only
    // adds background retries; the store itself stays the real one.
    init: async () => {},
  });
  return render(<App />);
}

/** Opens the sidebar menu of a workspace group. */
function openWorkspaceMenu(name: string) {
  fireEvent.click(screen.getByLabelText(`工作区操作 ${name}`));
}

function archiveWorkspace(name: string) {
  openWorkspaceMenu(name);
  fireEvent.click(screen.getByText("归档工作区"));
}

function deleteWorkspace(name: string) {
  openWorkspaceMenu(name);
  fireEvent.click(screen.getByText("删除工作区"));
}

describe("App archive/delete workspace scope sensitivity", () => {
  beforeEach(() => {
    confirmCalls.length = 0;
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: (message?: string) => {
        confirmCalls.push(String(message ?? ""));
        return true;
      },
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
   * `App.tsx:1657` - the archived path's key in the "you are archiving the
   * workspace you are standing in" guard. The guard compares the archived
   * path against the live workspace, so the two only meet when the spellings
   * differ: the live workspace is `c:\srv\proj` and the archived row is
   * `C:\srv\proj`. The local rule folds both onto one key and refuses the
   * archive; the remote rule keeps the two spellings apart and archives it.
   */
  it("keeps the archived path's own scope on the workspace guard", () => {
    const seed: Seed = {
      projects: [{ id: "p1", name: "Proj", path: UPPER }],
      archived: [],
      workspace: LOWER,
    };

    mountApp("local", seed);
    archiveWorkspace("Proj");
    const localArchived = storedArchivedPaths();

    mountApp("remote", seed);
    archiveWorkspace("Proj");
    const remoteArchived = storedArchivedPaths();

    expect(localArchived).toEqual([]);
    expect(remoteArchived).toEqual([UPPER]);
    expect(localArchived).not.toEqual(remoteArchived);
  });

  /**
   * `App.tsx:1658` - the live workspace's key in the same guard. Mirror image
   * of the case above: the archived row is `c:\srv\proj` and the live
   * workspace is `C:\srv\proj`, so only the workspace's own key can decide
   * whether the two spellings are one directory or two.
   */
  it("keeps the workspace's own scope on the workspace guard", () => {
    const seed: Seed = {
      projects: [{ id: "p1", name: "Proj", path: LOWER }],
      archived: [],
      workspace: UPPER,
    };

    mountApp("local", seed);
    archiveWorkspace("Proj");
    const localArchived = storedArchivedPaths();

    mountApp("remote", seed);
    archiveWorkspace("Proj");
    const remoteArchived = storedArchivedPaths();

    expect(localArchived).toEqual([]);
    expect(remoteArchived).toEqual([LOWER]);
    expect(localArchived).not.toEqual(remoteArchived);
  });

  /**
   * `App.tsx:1663` - the key the archive action looks up in the archived
   * collection. The collection already holds the folded spelling
   * `c:\srv\proj` while the row being archived is `C:\srv\proj`: under the
   * remote rule the two spellings are two entries and the row is archived a
   * second time under its own spelling, under the folded rule the row is the
   * very entry that is already there.
   *
   * The local arm cannot trigger the action here — at local scope the archived
   * collection filters this project out of the sidebar, so there is no row to
   * archive — it only records the seed readback baseline.
   */
  it("keeps the archived row's scope when looking it up in the archive", () => {
    const seed: Seed = {
      projects: [{ id: "p1", name: "Proj", path: UPPER }],
      archived: [LOWER],
      workspace: "",
    };

    mountApp("local", seed);
    const localArchived = storedArchivedPaths();

    mountApp("remote", seed);
    archiveWorkspace("Proj");
    const remoteArchived = storedArchivedPaths();

    expect(localArchived).toEqual([LOWER]);
    expect(remoteArchived).toEqual([LOWER, UPPER]);
    expect(localArchived).not.toEqual(remoteArchived);
  });

  /**
   * `App.tsx:1673` - the key the delete action computes from the deleted
   * row's own path. The deleted row is `C:\srv\Proj` and the other project is
   * its case twin `c:\srv\proj`: under the local rule the deleted row's key
   * folds onto the twin and the confirmation names the twin, under the remote
   * rule the key stays verbatim and the confirmation names the deleted row.
   */
  it("keeps the deleted row's scope when looking the project up", () => {
    const seed: Seed = {
      projects: [
        { id: "p1", name: "Alpha", path: LOWER },
        { id: "p2", name: "Proj", path: UPPER_SEGMENT },
      ],
      archived: [],
      workspace: "",
    };

    mountApp("local", seed);
    deleteWorkspace("Proj");
    const localMessage = confirmCalls[0] ?? "";

    confirmCalls.length = 0;
    mountApp("remote", seed);
    deleteWorkspace("Proj");
    const remoteMessage = confirmCalls[0] ?? "";

    expect(localMessage).toContain("Alpha");
    expect(remoteMessage).toContain("Proj");
    expect(localMessage).not.toEqual(remoteMessage);
  });

  /**
   * `App.tsx:1675` - the project lookup behind the delete confirmation. The
   * deleted row is `c:\srv\proj` and the other project is its case twin
   * `C:\srv\proj`: under the remote rule the twin is not a candidate (its
   * key stays verbatim) and the confirmation names the deleted row, under the
   * folded rule the twin folds onto the deleted row and is found first.
   */
  it("keeps the project lookup on the scope of the delete confirmation", () => {
    const seed: Seed = {
      projects: [
        { id: "p1", name: "Alpha", path: UPPER },
        { id: "p2", name: "Proj", path: LOWER },
      ],
      archived: [],
      workspace: "",
    };

    mountApp("local", seed);
    deleteWorkspace("Proj");
    const localMessage = confirmCalls[0] ?? "";

    confirmCalls.length = 0;
    mountApp("remote", seed);
    deleteWorkspace("Proj");
    const remoteMessage = confirmCalls[0] ?? "";

    expect(localMessage).toContain("Alpha");
    expect(remoteMessage).toContain("Proj");
    expect(localMessage).not.toEqual(remoteMessage);
  });

  /**
   * `App.tsx:1689` - the filter that decides which projects the delete action
   * keeps. The deleted row is `c:\srv\proj` and the other project is its case
   * twin `C:\srv\proj`: locally the twin folds onto the deleted row and goes
   * away with it, remotely the twin survives.
   */
  it("keeps the surviving projects on the scope of the delete filter", () => {
    const seed: Seed = {
      projects: [
        { id: "p1", name: "Alpha", path: UPPER },
        { id: "p2", name: "Proj", path: LOWER },
        { id: "p3", name: "Other", path: OTHER },
      ],
      archived: [],
      workspace: "",
    };

    mountApp("local", seed);
    deleteWorkspace("Proj");
    const localProjects = storedProjectPaths();

    mountApp("remote", seed);
    deleteWorkspace("Proj");
    const remoteProjects = storedProjectPaths();

    expect(localProjects).toEqual([OTHER]);
    expect(remoteProjects).toEqual([UPPER, OTHER]);
    expect(localProjects).not.toEqual(remoteProjects);
  });
});
