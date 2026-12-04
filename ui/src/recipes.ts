export interface RecipeEntry {
  id: string;
  recipe: {
    title: string;
    description: string;
    prompt?: string | null;
    instructions?: string | null;
  };
  file_path: string;
  last_modified: string;
  schedule_cron?: string | null;
  slash_command?: string | null;
}

export interface RecipeInput {
  title: string;
  description: string;
  prompt: string;
}

export function recipePayload(input: RecipeInput) {
  return {
    version: "1.0.0",
    title: input.title,
    description: input.description,
    prompt: input.prompt,
  };
}
