import type { ToolListItem } from "./acp/connection";

const OAUTH_MARKER = "[OAuth:";

export function parseOAuthUrl(message: string): string | null {
  if (!message.includes(OAUTH_MARKER)) return null;
  const match = message.match(/https?:\/\/[^\s"'<>]+/);
  return match ? match[0] : null;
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
