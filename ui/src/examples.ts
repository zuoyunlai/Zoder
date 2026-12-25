import { invoke, isTauri } from "@tauri-apps/api/core";
import { useAppStore } from "./state/store";

/**
 * Materializes and opens the bundled 3-minute example workspace
 * (differentiation-visibility FR-007). The Rust side only writes missing files,
 * so user edits to the example are preserved across opens.
 */
export async function openExampleWorkspace(): Promise<boolean> {
  if (!isTauri()) return false;
  const path = await invoke<string>("prepare_example_workspace");
  const store = useAppStore as unknown as {
    getState?: () => {
      setWorkspace?: (path: string) => Promise<void>;
    };
  };
  const setWorkspace = store.getState?.()?.setWorkspace;
  if (!setWorkspace) return true;
  await setWorkspace(path);
  return true;
}
