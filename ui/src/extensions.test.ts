import { describe, expect, it } from "vitest";
import { splitCommandLine } from "./extensions";

describe("splitCommandLine", () => {
  it("splits plain arguments", () => {
    expect(splitCommandLine("npx -y server C:\\work")).toEqual([
      "npx",
      "-y",
      "server",
      "C:\\work",
    ]);
  });

  it("keeps quoted arguments together", () => {
    expect(
      splitCommandLine('npx -y "C:\\Program Files\\server.exe" --flag'),
    ).toEqual(["npx", "-y", "C:\\Program Files\\server.exe", "--flag"]);
  });

  it("does not split on repeated whitespace", () => {
    expect(splitCommandLine("  node   server.js  ")).toEqual([
      "node",
      "server.js",
    ]);
  });
});
