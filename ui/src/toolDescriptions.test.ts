import { describe, expect, it } from "vitest";
import {
  baseToolName,
  localizedToolDescription,
} from "./toolDescriptions";

describe("toolDescriptions", () => {
  it("translates known built-in tools with an extension prefix", () => {
    expect(localizedToolDescription("developer__shell", "Run a command", "zh")).toContain(
      "shell 命令",
    );
    expect(localizedToolDescription("shell", "Run a command", "zh")).toContain(
      "shell 命令",
    );
  });

  it("keeps the backend description for unknown tools and English", () => {
    expect(
      localizedToolDescription("github__create_issue", "Open an issue", "zh"),
    ).toBe("Open an issue");
    expect(localizedToolDescription("developer__shell", "Run a command", "en")).toBe(
      "Run a command",
    );
  });

  it("only strips prefixes of built-in extensions", () => {
    expect(baseToolName("developer__shell")).toBe("shell");
    expect(baseToolName("analyze__analyze")).toBe("analyze");
    expect(baseToolName("github__shell")).toBe("github__shell");
  });
});
