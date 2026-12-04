import type { GooseExtension } from "./extensions";

export type RecipeParameterInputType =
  | "string"
  | "number"
  | "boolean"
  | "date"
  | "file"
  | "select";

export type RecipeParameterRequirement =
  | "required"
  | "optional"
  | "user_prompt";

export interface RecipeParameter {
  key: string;
  input_type: RecipeParameterInputType;
  requirement: RecipeParameterRequirement;
  description: string;
  default?: string | null;
  options?: string[] | null;
}

export interface RecipeSettings {
  goose_provider?: string | null;
  goose_model?: string | null;
  temperature?: number | null;
  max_turns?: number | null;
}

export interface RecipeExtension {
  type: string;
  name: string;
  [key: string]: unknown;
}

export interface RecipeResponse {
  json_schema: unknown;
}

export interface SubRecipe {
  name: string;
  path: string;
  description?: string | null;
  values?: Record<string, string> | null;
  sequential_when_repeated?: boolean;
}

export interface RecipeDefinition {
  version: string;
  title: string;
  description: string;
  instructions?: string | null;
  prompt?: string | null;
  activities?: string[] | null;
  parameters?: RecipeParameter[] | null;
  extensions?: RecipeExtension[] | null;
  settings?: RecipeSettings | null;
  author?: { contact?: string | null; metadata?: string | null } | null;
  response?: RecipeResponse | null;
  sub_recipes?: SubRecipe[] | null;
  retry?: unknown | null;
}

export interface RecipeEntry {
  id: string;
  recipe: RecipeDefinition;
  file_path: string;
  last_modified: string;
  schedule_cron?: string | null;
  slash_command?: string | null;
}

export function recipeExtensionFrom(
  extension: GooseExtension,
): RecipeExtension | null {
  const name = extension.name ?? extension.server?.name ?? "";
  if (extension.type === "builtin" || extension.type === "platform") {
    return {
      type: extension.type,
      name,
      description: extension.description,
      display_name: extension.display_name,
      bundled: extension.bundled,
      available_tools: extension.available_tools,
    };
  }

  const server = extension.server;
  if (!server) return null;

  if (server.type === "stdio") {
    return {
      type: "stdio",
      name: server.name ?? name,
      cmd: server.command ?? "",
      args: server.args ?? [],
      envs: Object.fromEntries(
        (server.env ?? []).map((item) => [item.name, item.value]),
      ),
      env_keys: [],
    };
  }

  if (server.type === "http" || server.type === "sse") {
    return {
      type: "streamable_http",
      name: server.name ?? name,
      uri: server.url ?? "",
      envs: {},
      env_keys: [],
      headers: Object.fromEntries(
        (server.headers ?? []).map((item) => [item.name, item.value]),
      ),
    };
  }

  return null;
}
