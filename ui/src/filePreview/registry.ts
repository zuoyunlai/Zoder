import { invoke } from "@tauri-apps/api/core";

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
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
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
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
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
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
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
}: PreviewContext): Promise<PreviewPayload> {
  throwIfAborted(signal);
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
}

export async function readFileMeta(
  workspace: string,
  path: string,
): Promise<FileMeta> {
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
  const { signal } = options;
  throwIfAborted(signal);
  const provider = previewRegistry.resolve(meta);
  const maxDimension = options.maxDimension ?? IMAGE_PREVIEW_MAX_DIMENSION;
  const key = [
    workspace,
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
      const payload = await provider.load({ meta, workspace, maxDimension });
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
  const meta = await readFileMeta(workspace, path);
  throwIfAborted(options.signal);
  return loadPreviewForMeta(workspace, meta, options);
}
