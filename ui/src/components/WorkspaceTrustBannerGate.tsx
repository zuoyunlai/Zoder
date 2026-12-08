import { isTauri } from "@tauri-apps/api/core";
import { WorkspaceTrustBanner } from "./WorkspaceTrustBanner";
import { useAppStore } from "../state/store";

export interface WorkspaceTrustBannerGateProps {
  onTrust: () => void;
  onExplain: () => void;
}

/**
 * Shows the untrusted-workspace banner only after the trust status has been
 * read, so a trusted workspace never flashes it during startup.
 */
export function WorkspaceTrustBannerGate({
  onTrust,
  onExplain,
}: WorkspaceTrustBannerGateProps) {
  const workspace = useAppStore((state) => state.workspace);
  const trust = useAppStore((state) => state.workspaceTrust);
  const loaded = useAppStore((state) => state.workspaceTrustLoaded);
  const prompt = useAppStore((state) => state.workspaceTrustPrompt);

  if (
    !isTauri() ||
    workspace === "" ||
    !loaded ||
    trust === "trusted" ||
    prompt !== null
  ) {
    return null;
  }

  return (
    <WorkspaceTrustBanner
      workspace={workspace}
      trust={trust}
      onTrust={onTrust}
      onExplain={onExplain}
    />
  );
}
