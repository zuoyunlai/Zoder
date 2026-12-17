import type {
  RecipeDefinition,
  RecipeEntry,
  RecipeParameter,
  SubRecipe,
} from "../../recipes";

export interface Draft {
  id: string | null;
  original: RecipeDefinition | null;
  lastModified: string | null;
  title: string;
  description: string;
  instructions: string;
  prompt: string;
  message: string;
  activities: string[];
  parameters: RecipeParameter[];
  provider: string;
  model: string;
  extensionKeys: string[];
  jsonSchema: string;
  subRecipes: SubRecipe[];
}

export interface SubDraft {
  index: number | null;
  name: string;
  path: string;
  description: string;
  sequential: boolean;
  values: Array<{ name: string; value: string }>;
  libraryId: string;
}

export interface SubCreateDraft {
  name: string;
  title: string;
  description: string;
  instructions: string;
  toolDescription: string;
  sequential: boolean;
  values: Array<{ name: string; value: string }>;
}

export interface ImportDraft {
  deeplink: string;
  content: string;
}

export function emptyPair(): { name: string; value: string } {
  return { name: "", value: "" };
}

export function pairsToRecord(
  pairs: Array<{ name: string; value: string }>,
): Record<string, string> | undefined {
  const record: Record<string, string> = {};
  for (const pair of pairs) {
    if (pair.name.trim()) record[pair.name.trim()] = pair.value;
  }
  return Object.keys(record).length ? record : undefined;
}

export const INPUT_TYPES: Array<{ value: RecipeParameter["input_type"]; label: string }> = [
  { value: "string", label: "文本" },
  { value: "number", label: "数字" },
  { value: "boolean", label: "布尔" },
  { value: "date", label: "日期" },
  { value: "file", label: "文件" },
  { value: "select", label: "选择" },
];

export const REQUIREMENTS: Array<{
  value: RecipeParameter["requirement"];
  label: string;
}> = [
  { value: "required", label: "必填" },
  { value: "optional", label: "可选" },
  { value: "user_prompt", label: "运行时询问" },
];

export function emptyDraft(): Draft {
  return {
    id: null,
    original: null,
    lastModified: null,
    title: "",
    description: "",
    instructions: "",
    prompt: "",
    message: "",
    activities: [],
    parameters: [],
    provider: "",
    model: "",
    extensionKeys: [],
    jsonSchema: "",
    subRecipes: [],
  };
}

export function splitActivities(activities: string[]): {
  message: string;
  buttons: string[];
} {
  const messageActivity = activities.find((activity) =>
    activity.toLowerCase().startsWith("message:"),
  );
  return {
    message: messageActivity ? messageActivity.replace(/^message:/i, "") : "",
    buttons: activities.filter(
      (activity) => !activity.toLowerCase().startsWith("message:"),
    ),
  };
}

export function draftFrom(entry: RecipeEntry): Draft {
  const activities = splitActivities(entry.recipe.activities ?? []);
  return {
    id: entry.id,
    original: entry.recipe,
    lastModified: entry.last_modified,
    title: entry.recipe.title,
    description: entry.recipe.description,
    instructions: entry.recipe.instructions ?? "",
    prompt: entry.recipe.prompt ?? "",
    message: activities.message,
    activities: activities.buttons,
    parameters: entry.recipe.parameters ?? [],
    provider: entry.recipe.settings?.goose_provider ?? "",
    model: entry.recipe.settings?.goose_model ?? "",
    extensionKeys: (entry.recipe.extensions ?? []).map((item) => item.name),
    jsonSchema: entry.recipe.response?.json_schema
      ? JSON.stringify(entry.recipe.response.json_schema, null, 2)
      : "",
    subRecipes: entry.recipe.sub_recipes ?? [],
  };
}

export function detectedKeys(...texts: string[]): string[] {
  const keys: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g)) {
      if (!keys.includes(match[1])) keys.push(match[1]);
    }
  }
  return keys;
}

export function withDetectedParameters(draft: Draft): Draft {
  const known = new Set(draft.parameters.map((parameter) => parameter.key));
  const added = detectedKeys(
    draft.instructions,
    draft.prompt,
    draft.message,
    ...draft.activities,
  )
    .filter((key) => !known.has(key))
    .map<RecipeParameter>((key) => ({
      key,
      input_type: "string",
      requirement: "required",
      description: "",
    }));
  return added.length
    ? { ...draft, parameters: [...draft.parameters, ...added] }
    : draft;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function choices(
  configOptions: unknown,
  id: string,
): Array<{ value: string; name: string }> {
  if (!Array.isArray(configOptions)) return [];
  const option = configOptions.find(
    (item) => typeof item === "object" && item !== null && (item as { id?: string }).id === id,
  ) as { options?: Array<{ value?: string; name?: string }> } | undefined;
  if (!Array.isArray(option?.options)) return [];
  return option.options
    .filter((item) => typeof item.value === "string")
    .map((item) => ({ value: item.value as string, name: item.name ?? item.value as string }));
}

