import { invoke, isTauri } from "@tauri-apps/api/core";
import { translate } from "./i18n";
import {
  loadAndApplyRuntimeConfig,
  type RuntimeConfig,
} from "./runtimeConfig";

export interface Bootstrap {
  acpUrl: string;
  token: string;
  cwd: string;
  /** Absent on the web pairing path; treated as the bundled backend. */
  backendId?: string;
  /**
   * `"bundled" | "stdio" | "websocket" | "ssh"`. Absent on the web pairing path
   * and in legacy stored payloads; treated as the bundled backend there.
   */
  backendKind?: string;
  /**
   * `"local"` for every non-SSH backend (the working directory lives on this
   * machine); `"remote"` for SSH backends (FR-004). Absent on the web pairing
   * path and in legacy stored payloads; treated as `"local"` there.
   */
  workspaceScope?: "local" | "remote";
  /**
   * Public reconnect epoch carried from the desktop backend. A reconnect whose
   * generation no longer matches is dropped (TECH.md:107). Absent off desktop.
   */
  generation?: number;
  /** Monotonic runtime incarnation (P0 T004); absent on legacy payloads. */
  incarnation?: number;
  /** `"live" | "unverifiable" | "exited"` (P0 T005); absent on legacy payloads. */
  liveness?: string;
  readOnly?: boolean;
}

const STORAGE_KEY = "zoder.bootstrap";

function httpBaseUrl(acpUrl: string): string {
  return acpUrl.replace(/^ws/, "http");
}

/**
 * `bootstrap.acpUrl` is legitimately empty while an external backend is still
 * starting or its start failed (`bootstrap.rs`: "Empty while no ACP bridge is
 * up"), and a pairing link can carry a value `new URL` rejects. Every dial path
 * reads the field through here so the banner shows a sentence the user can act
 * on instead of the runtime's English `TypeError: Invalid URL` (F-3).
 */
export function usableAcpUrl(acpUrl: string | undefined): string {
  const url = acpUrl?.trim() ?? "";
  if (!url) {
    throw new Error(translate("后端地址尚未就绪，请等待后端启动完成后重试"));
  }
  try {
    new URL(url);
  } catch {
    throw new Error(translate("后端地址无法解析，请从桌面端重新打开配对链接"));
  }
  return url;
}

async function applyRuntimeConfig(
  acpUrl: string,
  token: string,
): Promise<RuntimeConfig | null> {
  return loadAndApplyRuntimeConfig(httpBaseUrl(acpUrl), token);
}

async function exchangePairToken(acpUrl: string, token: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const httpUrl = new URL(httpBaseUrl(usableAcpUrl(acpUrl)));
    let response: Response;
    try {
      response = await fetch(new URL("/pair", httpUrl).toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
        signal: controller.signal,
      });
    } catch {
      throw new Error(
        translate("无法连接配对服务，请确认与桌面端在同一网络"),
      );
    }
    if (!response.ok) {
      throw new Error(translate("配对失败，请重新生成配对链接"));
    }
    const data = (await response.json()) as { token?: unknown };
    if (typeof data.token !== "string" || !data.token) {
      throw new Error(translate("配对失败，请重新生成配对链接"));
    }
    return data.token;
  } finally {
    clearTimeout(timer);
  }
}

export function storedBootstrap(): Bootstrap | null {
  const stored = sessionStorage.getItem(STORAGE_KEY);
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as Partial<Bootstrap>;
    if (typeof parsed.acpUrl !== "string" || typeof parsed.token !== "string") {
      return null;
    }
    return {
      acpUrl: parsed.acpUrl,
      token: parsed.token,
      cwd: typeof parsed.cwd === "string" ? parsed.cwd : "",
      ...(typeof parsed.backendId === "string"
        ? { backendId: parsed.backendId }
        : {}),
      ...(typeof parsed.backendKind === "string"
        ? { backendKind: parsed.backendKind }
        : {}),
      ...(parsed.workspaceScope === "local" || parsed.workspaceScope === "remote"
        ? { workspaceScope: parsed.workspaceScope }
        : {}),
      ...(typeof parsed.generation === "number"
        ? { generation: parsed.generation }
        : {}),
      ...(typeof parsed.incarnation === "number"
        ? { incarnation: parsed.incarnation }
        : {}),
      ...(typeof parsed.liveness === "string"
        ? { liveness: parsed.liveness }
        : {}),
      ...(parsed.readOnly ? { readOnly: true } : {}),
    };
  } catch {
    return null;
  }
}

export async function resolveBootstrap(): Promise<Bootstrap> {
  if (isTauri()) {
    return invoke<Bootstrap>("bootstrap");
  }

  const hashParams = new URLSearchParams(
    window.location.hash.replace(/^#/, ""),
  );
  const params =
    hashParams.has("acp") || hashParams.has("token")
      ? hashParams
      : new URLSearchParams(window.location.search);
  const acpUrl = params.get("acp");
  const token = params.get("token");

  if (acpUrl && token) {
    const bootstrap: Bootstrap = {
      acpUrl,
      token: await exchangePairToken(acpUrl, token),
      cwd: params.get("cwd") ?? "",
      ...(params.get("readonly") === "1" ? { readOnly: true } : {}),
    };
    const config = await applyRuntimeConfig(acpUrl, bootstrap.token);
    if (config?.readOnly) bootstrap.readOnly = true;
    if (config?.workspace && !bootstrap.cwd) bootstrap.cwd = config.workspace;
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(bootstrap));

    const url = new URL(window.location.href);
    url.hash = "";
    url.searchParams.delete("acp");
    url.searchParams.delete("token");
    url.searchParams.delete("cwd");
    history.replaceState({}, "", url);
    return bootstrap;
  }

  const stored = sessionStorage.getItem(STORAGE_KEY);
  if (stored) {
    const bootstrap = JSON.parse(stored) as Bootstrap;
    const config = await applyRuntimeConfig(
      bootstrap.acpUrl,
      bootstrap.token,
    );
    if (config?.readOnly) bootstrap.readOnly = true;
    if (config?.workspace && !bootstrap.cwd) bootstrap.cwd = config.workspace;
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(bootstrap));
    return bootstrap;
  }

  throw new Error(
    translate("未找到 ACP 连接信息，请从桌面端打开配对链接"),
  );
}
