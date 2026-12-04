export type ExtensionKind = "builtin" | "platform" | "mcp";

export interface ExtensionServerLike {
  type?: string;
  name?: string;
  command?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
  url?: string;
  headers?: Array<{ name: string; value: string }>;
  description?: string;
}

export interface GooseExtension {
  type: ExtensionKind;
  name?: string;
  display_name?: string;
  description?: string;
  bundled?: boolean;
  available_tools?: string[];
  server?: ExtensionServerLike;
}

export interface ExtensionEntry {
  extension: GooseExtension;
  enabled: boolean;
  configKey?: string;
}

export interface ExtensionList {
  extensions: ExtensionEntry[];
  available: ExtensionEntry[];
  warnings: string[];
}

export function extensionName(extension: GooseExtension): string {
  return (
    extension.display_name ??
    extension.name ??
    extension.server?.name ??
    extension.type
  );
}

export function extensionKey(extension: GooseExtension): string {
  return (
    extension.name ??
    extension.server?.name ??
    extension.display_name ??
    extension.type
  );
}

export function extensionKindLabel(kind: ExtensionKind): string {
  if (kind === "mcp") return "MCP";
  if (kind === "builtin") return "内置";
  return "平台";
}

export function isOfficialExtension(entry: ExtensionEntry): boolean {
  return entry.extension.bundled === true;
}
