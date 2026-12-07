export interface SkillEntry {
  type: string;
  name: string;
  description: string;
  content: string;
  path: string;
  global: boolean;
  writable: boolean;
  supportingFiles?: string[];
  properties?: Record<string, unknown>;
}

export interface SkillInput {
  name: string;
  description: string;
  content: string;
  global: boolean;
}
