export type ExtensionKind = "builtin" | "platform" | "mcp";

export interface GooseExtension {
  type: ExtensionKind;
  name?: string;
  display_name?: string;
  description?: string;
  bundled?: boolean;
  server?: {
    name?: string;
    description?: string;
  };
}

export interface ExtensionEntry {
  extension: GooseExtension;
  enabled: boolean;
  configKey?: string;
}

export interface ExtensionList {
  extensions: ExtensionEntry[];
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

export function extensionKindLabel(kind: ExtensionKind): string {
  if (kind === "mcp") return "MCP";
  if (kind === "builtin") return "内置";
  return "平台";
}
