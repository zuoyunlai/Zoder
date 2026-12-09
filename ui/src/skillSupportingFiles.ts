import { invoke, isTauri } from "@tauri-apps/api/core";

export interface SupportingFileDigest {
  relative: string;
  hash: string;
}

function absolutePath(path: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path);
}

export async function supportingFileDigests(
  skillDir: string,
): Promise<SupportingFileDigest[]> {
  if (
    typeof isTauri !== "function" ||
    !isTauri() ||
    !skillDir ||
    !absolutePath(skillDir)
  ) {
    return [];
  }
  try {
    const result = await invoke<SupportingFileDigest[]>(
      "skill_supporting_digests",
      { skillDir },
    );
    if (!Array.isArray(result)) return [];
    return result.filter(
      (entry) =>
        entry &&
        typeof entry.relative === "string" &&
        typeof entry.hash === "string",
    );
  } catch {
    return [];
  }
}
