import { describe, expect, it } from "vitest";
import {
  LOCAL_SLASH_COMMANDS,
  localizedCommandDescription,
  mergeSlashCommands,
} from "./slashCommands";

describe("mergeSlashCommands", () => {
  it("lists local commands before the remote ones", () => {
    const merged = mergeSlashCommands([
      { name: "compact", description: "Compact the conversation history" },
    ]);

    expect(merged.map((command) => command.name)).toEqual([
      ...LOCAL_SLASH_COMMANDS.map((command) => command.name),
      "compact",
    ]);
  });

  it("drops remote commands whose name collides with a local one", () => {
    const merged = mergeSlashCommands([
      { name: "Model", description: "model skill" },
      { name: "compact", description: "Compact the conversation history" },
    ]);

    const models = merged.filter(
      (command) => command.name.toLowerCase() === "model",
    );
    expect(models).toHaveLength(1);
    expect(models[0].description).toBe(
      LOCAL_SLASH_COMMANDS.find((command) => command.name === "model")
        ?.description,
    );
  });
});

describe("localizedCommandDescription", () => {
  it("translates local command descriptions to Chinese", () => {
    expect(
      localizedCommandDescription(
        { name: "help", description: "List available slash commands" },
        "zh",
      ),
    ).toBe("列出可用命令");
  });

  it("falls back to the command description for unknown names", () => {
    expect(
      localizedCommandDescription(
        { name: "review", description: "Review the changes" },
        "zh",
      ),
    ).toBe("Review the changes");
  });
});
