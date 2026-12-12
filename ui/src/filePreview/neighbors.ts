import type { DirEntry, DirListing } from "../workspace";
import type { RemoteBrowseTarget } from "../remoteStatus";
import { loadPreviewForMeta, readFileMeta } from "./registry";

const PRELOADABLE_KINDS = new Set(["text", "markdown", "image"]);
const PRELOAD_MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export function parentDirectory(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(0, index) : "";
}

export function neighborPaths(
  entries: DirEntry[],
  currentPath: string,
  radius = 1,
): string[] {
  if (radius <= 0) return [];
  const target = currentPath.replace(/\\/g, "/");
  const index = entries.findIndex(
    (entry) => !entry.isDir && entry.path.replace(/\\/g, "/") === target,
  );
  if (index < 0) return [];

  const left: string[] = [];
  for (let cursor = index - 1; cursor >= 0 && left.length < radius; cursor--) {
    if (!entries[cursor].isDir) left.push(entries[cursor].path);
  }

  const right: string[] = [];
  for (
    let cursor = index + 1;
    cursor < entries.length && right.length < radius;
    cursor++
  ) {
    if (!entries[cursor].isDir) right.push(entries[cursor].path);
  }

  return [...left.reverse(), ...right];
}

export interface PreloadNeighborOptions {
  radius?: number;
  signal?: AbortSignal;
  /**
   * Present when the listing comes from a remote workspace session. Neighbor
   * preloading is skipped outright in that case (see the body): every preload is
   * an SFTP round trip, and `with_channel` may open a fresh ssh channel for it.
   */
  remote?: RemoteBrowseTarget | null;
}

export async function preloadNeighborPreviews(
  workspace: string,
  currentPath: string,
  listDir: (relative: string) => Promise<DirListing>,
  options: PreloadNeighborOptions = {},
): Promise<string[]> {
  const { radius = 1, signal, remote } = options;
  if (signal?.aborted) return [];
  // FR-007 is read-on-demand. A radius of 1 means two extra `remote_fs_stat`
  // calls plus up to two body reads per click, and remote reads have no server-side
  // cancellation (`signal` only means "the UI stopped caring"), so speculative
  // prefetch would pile up unread SFTP traffic behind every selection. Local
  // preloading is untouched.
  if (remote) return [];

  let listing: DirListing;
  try {
    listing = await listDir(parentDirectory(currentPath));
  } catch {
    return [];
  }
  if (signal?.aborted) return [];

  const paths = neighborPaths(listing.entries, currentPath, radius);
  const loaded: string[] = [];
  let cursor = 0;

  async function worker() {
    while (cursor < paths.length) {
      const path = paths[cursor];
      cursor += 1;
      if (signal?.aborted) return;

      try {
        const meta = await readFileMeta(workspace, path);
        if (signal?.aborted) return;
        if (!PRELOADABLE_KINDS.has(meta.kind)) continue;
        if (meta.kind === "image" && meta.size > PRELOAD_MAX_IMAGE_BYTES) {
          continue;
        }
        await loadPreviewForMeta(workspace, meta, { signal });
        loaded.push(path);
      } catch {
        // Neighbor preloading is best effort; the selected file still loads normally.
      }
    }
  }

  await Promise.all([worker(), worker()]);
  return loaded;
}
