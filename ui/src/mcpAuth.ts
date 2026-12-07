import type { ToolListItem } from "./acp/connection";

const OAUTH_MARKER = "[OAuth:";
const URL_PATTERN = /https?:\/\/[^\s"'<>\\`]+/g;
const OAUTH_URL_PATTERN = /oauth/i;

export function parseOAuthUrl(message: string): string | null {
  const urls = message.match(URL_PATTERN);
  if (!urls) return null;
  if (message.includes(OAUTH_MARKER)) return urls[0];
  return urls.find((url) => OAUTH_URL_PATTERN.test(url)) ?? null;
}

export function toolsForExtension(
  tools: ToolListItem[],
  extensionName: string,
): ToolListItem[] {
  const prefix = `${extensionName}__`;
  return tools.filter((tool) => tool.name.startsWith(prefix));
}

export function connectionStatus(
  tools: ToolListItem[],
  extensionName: string,
): "connected" | "missing" {
  return toolsForExtension(tools, extensionName).length > 0
    ? "connected"
    : "missing";
}
