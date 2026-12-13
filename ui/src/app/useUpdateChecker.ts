import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { logError } from "../log";
import { createVersionedStorage } from "../settings/schema";
import {
  fetchLatestRelease,
  isNewerVersion,
  type ReleaseInfo,
} from "../update";

const updateCheckStorage = createVersionedStorage<number>({
  key: "zoder.updateCheckedAt",
  version: 1,
  empty: () => 0,
  parse: (value) =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined,
});

export function useUpdateChecker(): ReleaseInfo | null {
  const [availableRelease, setAvailableRelease] =
    useState<ReleaseInfo | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    const last = updateCheckStorage.load();
    if (last > 0 && Date.now() - last < 24 * 60 * 60 * 1000) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const release = await fetchLatestRelease();
          if (cancelled) return;
          const version = await import("@tauri-apps/api/app")
            .then(({ getVersion }) => getVersion())
            .catch((error) => {
              logError("app-version", error);
              return "0.1.0";
            });
          if (isNewerVersion(release.version, version)) {
            setAvailableRelease(release);
          } else {
            updateCheckStorage.save(Date.now());
          }
        } catch {
          // Offline or the repository is not reachable.
        }
      })();
    }, 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  return availableRelease;
}
