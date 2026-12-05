export interface SlashCommand {
  name: string;
  description: string;
  inputHint?: string | null;
}
