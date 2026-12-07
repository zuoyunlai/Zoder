import { convertFileSrc, invoke } from "@tauri-apps/api/core";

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
}: PreviewContext): Promise<PreviewPayload> {
  const content = await invoke<string>("read_workspace_file", {
    workspace,
    relative: meta.path,
  });
  return { content };
}

async function loadImage({
  meta,
  workspace,
  maxDimension,
}: PreviewContext): Promise<PreviewPayload> {
  const image = await invoke<string>("read_workspace_image", {
    workspace,
    relative: meta.path,
    maxDimension: maxDimension ?? IMAGE_PREVIEW_MAX_DIMENSION,
  });
  return { image };
}

async function loadMedia({
  meta,
  workspace,
}: PreviewContext): Promise<PreviewPayload> {
  const path = await invoke<string>("prepare_workspace_media", {
    workspace,
    relative: meta.path,
  });
  return { url: convertFileSrc(path) };
}

async function loadHtml({
  meta,
  workspace,
}: PreviewContext): Promise<PreviewPayload> {
  const url = await invoke<string>("prepare_workspace_html", {
    workspace,
    relative: meta.path,
  });
  return { url };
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

export async function loadPreviewForFile(
  workspace: string,
  path: string,
  options: LoadPreviewOptions = {},
): Promise<LoadedPreview> {
  const meta = await readFileMeta(workspace, path);
  return loadPreviewForMeta(workspace, meta, options);
}
