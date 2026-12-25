import { useAppStore } from "./state/store";

export type ProviderReloadOutcome =
  | { status: "applied" | "deferred" | "skipped" }
  | { status: "failed"; error?: string };

/**
 * Applies saved provider config/key changes in place (differentiation-visibility
 * FR-005). Split from the component so tests that replace the store can keep
 * the component decoupled from the reconnect implementation.
 */
export async function reloadAfterProviderChange(): Promise<ProviderReloadOutcome> {
  const store = useAppStore as unknown as {
    getState?: () => {
      reloadAfterProviderChange?: () => Promise<ProviderReloadOutcome>;
    };
  };
  const action = store.getState?.()?.reloadAfterProviderChange;
  if (!action) return { status: "skipped" };
  return action();
}

export function providerReloadMessageKey(
  status: ProviderReloadOutcome["status"],
): string {
  switch (status) {
    case "applied":
      return "配置已更新并重新连接内置后端";
    case "deferred":
      return "配置已更新；当前回合或审批结束后自动重连生效";
    default:
      return "配置已更新；将在下次使用 goose（内置）时生效";
  }
}
