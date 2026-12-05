export interface GooseApp {
  uri: string;
  name: string;
  description?: string | null;
  mimeType?: string;
  text?: string | null;
  mcpServers?: string[];
  deletable?: boolean;
}
