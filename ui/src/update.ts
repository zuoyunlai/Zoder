import { invoke, isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { getUpdateChannel, type UpdateChannel } from "./preferences";

export interface ReleaseInfo {
  version: string;
  url: string;
  name: string;
  notes: string;
  publishedAt: string;
  installable?: boolean;
}

const RELEASE_API =
  "https://api.github.com/repos/zuoyunlai/Zoder/releases/latest";
const RELEASE_FALLBACK = "https://github.com/zuoyunlai/Zoder/releases/latest";

export function normalizeVersion(value: string): string {
  return value.trim().replace(/^v/i, "");
}

function coreSegments(value: string): number[] {
  return normalizeVersion(value)
    .split("-")[0]
    .split(".")
    .map((part) => {
      const number = Number.parseInt(part, 10);
      return Number.isFinite(number) ? number : 0;
    });
}

export function compareVersions(left: string, right: string): number {
  const a = coreSegments(left);
  const b = coreSegments(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function isNewerVersion(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0;
}

export async function fetchLatestRelease(
  fetcher: typeof fetch = fetch,
  channel: UpdateChannel = getUpdateChannel(),
): Promise<ReleaseInfo> {
  if (isTauri()) {
    try {
      const update = await Promise.race([
        invoke<{
          version: string;
          currentVersion: string;
          body: string;
        } | null>("check_update", { channel }),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("更新检查超时")), 10_000);
        }),
      ]);
      const version = update?.version ?? (await getVersion().catch(() => "0.0.0"));
      return {
        version: normalizeVersion(version),
        url: RELEASE_FALLBACK,
        name: "",
        notes: update?.body ?? "",
        publishedAt: "",
        installable: Boolean(update),
      };
    } catch (error) {
      if (channel !== "stable") {
        throw error instanceof Error ? error : new Error(String(error));
      }
      // The stable channel may fall back to the public release feed.
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetcher(RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`检查更新失败（HTTP ${response.status}）`);
    }

    const data = (await response.json()) as Record<string, unknown>;
    if (typeof data.tag_name !== "string" || !data.tag_name.trim()) {
      throw new Error("无效的版本信息");
    }

    return {
      version: normalizeVersion(data.tag_name),
      url:
        typeof data.html_url === "string" && data.html_url
          ? data.html_url
          : RELEASE_FALLBACK,
      name: typeof data.name === "string" ? data.name : "",
      notes: typeof data.body === "string" ? data.body : "",
      publishedAt:
        typeof data.published_at === "string" ? data.published_at : "",
      installable: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function installNativeUpdate(
  channel: UpdateChannel = getUpdateChannel(),
): Promise<void> {
  if (!isTauri()) {
    throw new Error("仅桌面端支持自动安装更新");
  }
  await invoke("install_update", { channel });
}
