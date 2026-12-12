import { invoke } from "@tauri-apps/api/core";
import {
  remoteFsReadText,
  remoteFsStat,
  type RemoteEntryView,
} from "../remoteAdmin";
import type { RemoteBrowseTarget } from "../remoteStatus";

export type PreviewKind =
  | "text"
  | "markdown"
  | "image"
  | "pdf"
  | "audio"
  | "video"
  | "html"
  | "binary";

export const IMAGE_PREVIEW_MAX_DIMENSION = 2048;
const PREVIEW_CACHE_MAX_BYTES = 16 * 1024 * 1024;

export interface FileMeta {
  path: string;
  mime: string;
  kind: PreviewKind;
  size: number;
  mtimeMs: number;
}

export function isMediaKind(kind: PreviewKind): boolean {
  return kind === "pdf" || kind === "audio" || kind === "video";
}

export interface PreviewPayload {
  content?: string;
  image?: string;
  url?: string;
}

export interface PreviewContext {
  meta: FileMeta;
  workspace: string;
  maxDimension?: number;
  signal?: AbortSignal;
  requestId?: string;
  /**
   * Set when the file lives in a connected remote workspace (FR-007). The read then
   * goes to the `remote_fs_*` commands with the verbatim `RemoteEntryView.path` in
   * `meta.path` instead of `workspace` + relative, and every content-hungry provider
   * (image / media / html) is refused rather than aimed at a local path.
   */
  remote?: RemoteBrowseTarget | null;
}

export interface PreviewProvider {
  id: string;
  kind: PreviewKind;
  priority: number;
  canOpen(meta: FileMeta): boolean;
  load(context: PreviewContext): Promise<PreviewPayload>;
}

export interface PreviewResolveOptions {
  disabled?: readonly string[];
}

export interface PreviewRegistry {
  register(provider: PreviewProvider): () => void;
  resolve(meta: FileMeta, options?: PreviewResolveOptions): PreviewProvider;
  providers(): readonly PreviewProvider[];
}

async function loadText({
  meta,
  workspace,
  signal,
  requestId,
  remote,
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
  if (remote) {
    // `meta.path` is the verbatim remote path the listing handed back; the backend
    // confines it again with `resolve_within`. An oversized or non-UTF-8 file has no
    // partial body to fall back on — it rejects with the Chinese error string, which
    // the preview shows as its error state (FR-007 / AC-007).
    const file = await withAbort(
      remoteFsReadText(remote.profileId, meta.path),
      signal,
    );
    return { content: file.text };
  }
  const args = {
    workspace,
    relative: meta.path,
  };
  const content =
    signal && requestId
      ? await invokeCancellable<string>("read_workspace_file", args, requestId, signal)
      : await invoke<string>("read_workspace_file", args);
  return { content };
}

async function loadImage({
  meta,
  workspace,
  maxDimension,
  signal,
  requestId,
  remote,
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
  // FR-007 asks for image *metadata* only, and T016 ships no binary transfer, so
  // nothing is fetched. `remoteFileMeta` already classifies an image as metadata-only,
  // which makes this a second line of defence against ever aiming
  // `read_workspace_image` — a local command T009 guards — at a remote path.
  if (remote) return {};
  const args = {
    workspace,
    relative: meta.path,
    maxDimension: maxDimension ?? IMAGE_PREVIEW_MAX_DIMENSION,
  };
  const image =
    signal && requestId
      ? await invokeCancellable<string>("read_workspace_image", args, requestId, signal)
      : await invoke<string>("read_workspace_image", args);
  return { image };
}

async function loadMedia({
  meta,
  workspace,
  signal,
  remote,
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
  // `prepare_workspace_media` is local-scope only (media.rs:111), and it stages a
  // copy of the file: out of scope for a read-only remote browse.
  if (remote) return {};
  const url = await invoke<string>("prepare_workspace_media", {
    workspace,
    relative: meta.path,
  });
  return { url };
}

async function loadHtml({
  meta,
  workspace,
  signal,
  remote,
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
  // Same reasoning as `loadMedia`: `prepare_workspace_html` is local-scope only
  // (html_preview.rs:123).
  if (remote) return {};
  const url = await invoke<string>("prepare_workspace_html", {
    workspace,
    relative: meta.path,
  });
  return { url };
}

function abortError(): Error {
  const error = new Error("preview aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/**
 * Rejects with the same `AbortError` `invokeCancellable` produces, but without its
 * `cancel_workspace_read` round trip: the remote read commands take no request id
 * (`remote_fs.rs:1719-1736`), so there is nothing on the server to cancel. Aborting
 * therefore means "the UI no longer wants the body", not "the SFTP round trip ends" —
 * the backend still runs to completion, worst case one `REQUEST_TIMEOUT` (5 s).
 */
function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    const settle = (callback: () => void) => {
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    promise.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
  });
}

/**
 * Remote preview buckets, mirroring the backend's `preview_kind` plus the mimes of
 * `mime_for_path` (`workspace.rs:319-386`) for the classes a read-only browse must
 * not fetch. Anything else is offered as text, and the backend decides by content: a
 * file that turns out to be binary or over 200 KB rejects there and the refusal is
 * displayed, rather than being guessed at here.
 */
const REMOTE_METADATA_ONLY: Record<string, { bucket: PreviewKind; mime: string }> = {
  png: { bucket: "image", mime: "image/png" },
  jpg: { bucket: "image", mime: "image/jpeg" },
  jpeg: { bucket: "image", mime: "image/jpeg" },
  gif: { bucket: "image", mime: "image/gif" },
  webp: { bucket: "image", mime: "image/webp" },
  bmp: { bucket: "image", mime: "image/bmp" },
  svg: { bucket: "image", mime: "image/svg+xml" },
  ico: { bucket: "image", mime: "image/x-icon" },
  avif: { bucket: "image", mime: "image/avif" },
  pdf: { bucket: "pdf", mime: "application/pdf" },
  mp3: { bucket: "audio", mime: "audio/mpeg" },
  wav: { bucket: "audio", mime: "audio/wav" },
  ogg: { bucket: "audio", mime: "audio/ogg" },
  flac: { bucket: "audio", mime: "audio/flac" },
  m4a: { bucket: "audio", mime: "audio/mp4" },
  mp4: { bucket: "video", mime: "video/mp4" },
  webm: { bucket: "video", mime: "video/webm" },
  mov: { bucket: "video", mime: "video/quicktime" },
  mkv: { bucket: "video", mime: "video/x-matroska" },
  avi: { bucket: "video", mime: "video/x-msvideo" },
  html: { bucket: "html", mime: "text/html" },
  htm: { bucket: "html", mime: "text/html" },
};

/**
 * The `FileMeta` a remote entry gets, from `remote_fs_stat` alone.
 *
 * Non-text classes collapse to `kind: "binary"` because that is the shape the UI
 * already has for "metadata, no content": `FilePreview` renders its binary branch with
 * the mime and the byte size and no editor (FR-007's "查看图片元信息"), which is why no
 * new display state is introduced. The mime stays truthful.
 */
export function remoteFileMeta(entry: RemoteEntryView): FileMeta {
  const extension = entry.name.includes(".")
    ? entry.name.slice(entry.name.lastIndexOf(".") + 1).toLowerCase()
    : "";
  const metadata = REMOTE_METADATA_ONLY[extension];
  if (metadata) {
    return {
      path: entry.path,
      mime: metadata.mime,
      kind: "binary",
      size: entry.size ?? 0,
      mtimeMs: entry.mtimeMs ?? 0,
    };
  }
  const markdown = extension === "md" || extension === "markdown";
  return {
    path: entry.path,
    mime: markdown ? "text/markdown" : "text/plain",
    kind: markdown ? "markdown" : "text",
    size: entry.size ?? 0,
    mtimeMs: entry.mtimeMs ?? 0,
  };
}

function newRequestId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function invokeCancellable<T>(
  command: string,
  args: Record<string, unknown>,
  requestId: string,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = () => {
      void invoke("cancel_workspace_read", { requestId }).catch(() => {});
      finish(() => reject(abortError()));
    };

    signal.addEventListener("abort", onAbort, { once: true });
    invoke<T>(command, { ...args, requestId }).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

const binaryProvider: PreviewProvider = {
  id: "binary",
  kind: "binary",
  priority: 0,
  canOpen: () => true,
  load: async () => ({}),
};

export const DEFAULT_PREVIEW_PROVIDERS: readonly PreviewProvider[] = [
  {
    id: "markdown",
    kind: "markdown",
    priority: 100,
    canOpen: (meta) => meta.kind === "markdown",
    load: loadText,
  },
  {
    id: "text",
    kind: "text",
    priority: 80,
    canOpen: (meta) => meta.kind === "text",
    load: loadText,
  },
  {
    id: "image",
    kind: "image",
    priority: 60,
    canOpen: (meta) => meta.kind === "image",
    load: loadImage,
  },
  {
    id: "pdf",
    kind: "pdf",
    priority: 75,
    canOpen: (meta) => meta.kind === "pdf",
    load: loadMedia,
  },
  {
    id: "audio",
    kind: "audio",
    priority: 74,
    canOpen: (meta) => meta.kind === "audio",
    load: loadMedia,
  },
  {
    id: "video",
    kind: "video",
    priority: 74,
    canOpen: (meta) => meta.kind === "video",
    load: loadMedia,
  },
  {
    id: "html",
    kind: "html",
    priority: 72,
    canOpen: (meta) => meta.kind === "html",
    load: loadHtml,
  },
  binaryProvider,
];

export function createPreviewRegistry(
  initial: readonly PreviewProvider[] = DEFAULT_PREVIEW_PROVIDERS,
): PreviewRegistry {
  const providers = [...initial];

  return {
    register(provider) {
      providers.push(provider);
      return () => {
        const index = providers.indexOf(provider);
        if (index >= 0) providers.splice(index, 1);
      };
    },
    resolve(meta, options = {}) {
      const disabled = new Set(options.disabled ?? []);
      const candidates = providers
        .filter((provider) => !disabled.has(provider.id) && provider.canOpen(meta))
        .sort((left, right) => right.priority - left.priority);

      return candidates[0] ?? binaryProvider;
    },
    providers: () => providers,
  };
}

export const previewRegistry = createPreviewRegistry();

export function resolvePreviewProvider(
  meta: FileMeta,
  options?: PreviewResolveOptions,
): PreviewProvider {
  return previewRegistry.resolve(meta, options);
}

export async function releaseWorkspaceMedia(): Promise<void> {
  await invoke("release_workspace_media");
}

export async function releaseWorkspaceHtml(): Promise<void> {
  await invoke("release_workspace_html");
}

export interface LoadedPreview {
  meta: FileMeta;
  provider: PreviewProvider;
  payload: PreviewPayload;
}

interface CacheEntry {
  value: LoadedPreview;
  bytes: number;
}

export class PreviewCache {
  private entries = new Map<string, CacheEntry>();
  private bytes = 0;

  constructor(private readonly maxBytes = PREVIEW_CACHE_MAX_BYTES) {}

  get(key: string): LoadedPreview | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: LoadedPreview): void {
    const bytes =
      (value.payload.content?.length ?? 0) +
      (value.payload.image?.length ?? 0) +
      (value.payload.url?.length ?? 0);
    if (bytes > this.maxBytes) return;

    const previous = this.entries.get(key);
    if (previous) {
      this.bytes -= previous.bytes;
      this.entries.delete(key);
    }
    while (this.bytes + bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const entry = this.entries.get(oldest);
      if (entry) this.bytes -= entry.bytes;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  get byteSize(): number {
    return this.bytes;
  }
}

export const previewCache = new PreviewCache();
const cacheableKinds = new Set<PreviewKind>(["text", "markdown", "image"]);
const inFlightPreviews = new Map<string, Promise<LoadedPreview>>();

export function clearPreviewCache(): void {
  previewCache.clear();
  inFlightPreviews.clear();
}

export interface LoadPreviewOptions {
  maxDimension?: number;
  signal?: AbortSignal;
  /** Present only while a remote workspace session is live; see `PreviewContext.remote`. */
  remote?: RemoteBrowseTarget | null;
}

export async function readFileMeta(
  workspace: string,
  path: string,
  options: { remote?: RemoteBrowseTarget | null } = {},
): Promise<FileMeta> {
  const { remote } = options;
  if (remote) {
    // `read_workspace_file_meta` is local-scope only (workspace.rs:986), so the
    // metadata a remote preview needs comes from the remote command instead.
    const entry = await remoteFsStat(remote.profileId, path);
    return remoteFileMeta(entry);
  }
  return invoke<FileMeta>("read_workspace_file_meta", {
    workspace,
    relative: path,
  });
}

export async function loadPreviewForMeta(
  workspace: string,
  meta: FileMeta,
  options: LoadPreviewOptions = {},
): Promise<LoadedPreview> {
  const { signal, remote } = options;
  throwIfAborted(signal);
  const provider = previewRegistry.resolve(meta);
  const maxDimension = options.maxDimension ?? IMAGE_PREVIEW_MAX_DIMENSION;
  const key = [
    workspace,
    // A reconnect can hand the same-looking remote path to a different host, so the
    // profile belongs in the identity of a cached body.
    remote?.profileId ?? "",
    meta.path,
    meta.mtimeMs,
    meta.size,
    meta.kind,
    maxDimension,
  ].join("\u0000");
  const cacheable = cacheableKinds.has(provider.kind);

  if (cacheable) {
    const cached = previewCache.get(key);
    if (cached) return cached;
  }

  if (!signal) {
    const pending = inFlightPreviews.get(key);
    if (pending) return pending;

    const request = (async () => {
      const payload = await provider.load({ meta, workspace, maxDimension, remote });
      const result = { meta, provider, payload };
      if (cacheable) previewCache.set(key, result);
      return result;
    })().finally(() => {
      inFlightPreviews.delete(key);
    });

    inFlightPreviews.set(key, request);
    return request;
  }

  const payload = await provider.load({
    meta,
    workspace,
    maxDimension,
    signal,
    requestId: newRequestId(),
    remote,
  });
  throwIfAborted(signal);
  const result = { meta, provider, payload };
  if (cacheable) previewCache.set(key, result);
  return result;
}

export async function loadPreviewForFile(
  workspace: string,
  path: string,
  options: LoadPreviewOptions = {},
): Promise<LoadedPreview> {
  throwIfAborted(options.signal);
  const meta = await readFileMeta(workspace, path, options);
  throwIfAborted(options.signal);
  return loadPreviewForMeta(workspace, meta, options);
}
