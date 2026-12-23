import type { PresetAuthHint } from "./backendPresets";

type Translate = (
  text: string,
  params?: Record<string, string | number>,
) => string;

/**
 * The authentication sentence for a preset (FR-016). The preset table carries
 * the stable key, so the copy lives here and is translated once. Shared by the
 * backend form and the model-provider page.
 */
export function backendAuthHintText(
  t: Translate,
  hint: PresetAuthHint,
): string {
  switch (hint) {
    case "goose-provider-config":
      return t("需要先在 goose 中配置 provider（模型与密钥）；Zoder 不代管这些凭据。");
    case "claude-login":
      return t("需要先登录 Claude CLI；订阅额度与 Agent SDK 计费不同，请按需选择。");
    case "codex-app-server":
      return t("需要 Codex 登录；适配器会启动并固定自己的 codex app-server 版本。");
    case "gemini-login":
      return t("需要先登录 Gemini CLI。");
  }
}
