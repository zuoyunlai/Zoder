import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const OAUTH_EVENT = "zoder://oauth";

export async function listenForOAuthUrls(
  handler: (url: string) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen<string>(OAUTH_EVENT, (event) => {
    if (typeof event.payload === "string" && event.payload) {
      handler(event.payload);
    }
  });
}
