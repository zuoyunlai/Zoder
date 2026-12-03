import { invoke, isTauri } from "@tauri-apps/api/core";

export interface Bootstrap {
  acpUrl: string;
  token: string;
  cwd: string;
}

const STORAGE_KEY = "rustcode.bootstrap";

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
      token,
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

  throw new Error("未找到 ACP 连接信息，请从桌面端打开配对链接");
}
