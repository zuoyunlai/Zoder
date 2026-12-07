import type { CommandHandoff } from "./components/CommandPalette";

export interface HandoffCommand {
  id: string;
  title: string;
  run: () => void | Promise<void>;
  handoffs?: CommandHandoff[];
}

export interface HandoffResolution {
  command?: HandoffCommand;
  prompt?: string;
  send?: boolean;
}

export function resolveHandoff(
  item: CommandHandoff,
  commands: HandoffCommand[],
): HandoffResolution {
  if (item.commandId) {
    const command = commands.find((candidate) => candidate.id === item.commandId);
    return command ? { command } : {};
  }
  if (item.prompt) {
    return { prompt: item.prompt, send: item.send === true };
  }
  return {};
}
