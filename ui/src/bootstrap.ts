import { invoke, isTauri } from "@tauri-apps/api/core";
import { translate } from "./i18n";

export interface Bootstrap {
  acpUrl: string;
  token: string;
  cwd: string;
}

const STORAGE_KEY = "zoder.bootstrap";

async function exchangePairToken(acpUrl: string, token: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const httpUrl = new URL(acpUrl.replace(/^ws/, "http"));
    const response = await fetch(new URL("/pair", httpUrl).toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: controller.signal,
    });
    if (!response.ok) return token;
    const data = (await response.json()) as { token?: unknown };
    return typeof data.token === "string" && data.token ? data.token : token;
  } catch {
    return token;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveBootstrap(): Promise<Bootstrap> {
  if (isTauri()) {
    return invoke<Bootstrap>("bootstrap");
  }

  const params = new URLSearchParams(window.location.search);
  const acpUrl = params.get("acp");
  const token = params.get("token");

  if (acpUrl && token) {
    const bootstrap: Bootstrap = {
      acpUrl,
      token: await exchangePairToken(acpUrl, token),
      cwd: params.get("cwd") ?? "",
    };
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(bootstrap));

    const url = new URL(window.location.href);
    url.searchParams.delete("acp");
    url.searchParams.delete("token");
    url.searchParams.delete("cwd");
    history.replaceState({}, "", url);
    return bootstrap;
  }

  const stored = sessionStorage.getItem(STORAGE_KEY);
  if (stored) {
    return JSON.parse(stored) as Bootstrap;
  }

  throw new Error(
    translate("未找到 ACP 连接信息，请从桌面端打开配对链接"),
  );
}
