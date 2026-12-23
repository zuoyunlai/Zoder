import { describe, expect, it } from "vitest";
import { localizedToolTitle } from "./toolTitle";

describe("localizedToolTitle", () => {
  it("localizes goose tools from the tool name and raw input", () => {
    expect(
      localizedToolTitle(
        {
          title: "reading index.rs source sections",
          toolName: "developer__read_file",
          rawInput: { path: "src/index.rs" },
        },
        "zh",
      ),
    ).toBe("读取 src/index.rs");
  });

  it("falls back to the ACP tool kind for non-goose backends", () => {
    expect(
      localizedToolTitle(
        {
          title: "Read File",
          toolKind: "read",
          rawInput: { file_path: "ui/src/App.tsx" },
        },
        "zh",
      ),
    ).toBe("读取 ui/src/App.tsx");
  });

  it("localizes execute and search calls from their parameters", () => {
    expect(
      localizedToolTitle(
        {
          title: "Shell",
          toolKind: "execute",
          rawInput: { command: "cargo test --all" },
        },
        "zh",
      ),
    ).toBe("执行 cargo test --all");
    expect(
      localizedToolTitle(
        {
          title: "Grep",
          toolKind: "search",
          rawInput: { pattern: "applyUpdate" },
        },
        "zh",
      ),
    ).toBe("搜索 applyUpdate");
  });

  it("uses a generic action label when no detail argument is present", () => {
    expect(
      localizedToolTitle({ title: "read", toolKind: "read" }, "zh"),
    ).toBe("读取文件");
    expect(
      localizedToolTitle({ title: "shell", toolName: "shell" }, "zh"),
    ).toBe("执行命令");
  });

  it("keeps the backend title for unknown tools", () => {
    expect(
      localizedToolTitle(
        { title: "summoning a subagent", toolKind: "other", rawInput: {} },
        "zh",
      ),
    ).toBe("summoning a subagent");
  });

  it("keeps an already-Chinese title", () => {
    expect(
      localizedToolTitle(
        {
          title: "读取配置",
          toolKind: "read",
          rawInput: { path: "config.toml" },
        },
        "zh",
      ),
    ).toBe("读取配置");
  });

  it("keeps the original title in English UI", () => {
    expect(
      localizedToolTitle(
        {
          title: "reading index.rs",
          toolKind: "read",
          rawInput: { path: "src/index.rs" },
        },
        "en",
      ),
    ).toBe("reading index.rs");
  });

  it("uses only the first line and truncates long details", () => {
    expect(
      localizedToolTitle(
        {
          title: "shell",
          toolKind: "execute",
          rawInput: { command: "npm test\nnpm run build" },
        },
        "zh",
      ),
    ).toBe("执行 npm test");
    const long = "x".repeat(120);
    const label = localizedToolTitle(
      { title: "shell", toolKind: "execute", rawInput: { command: long } },
      "zh",
    );
    expect(label.startsWith("执行 xxx")).toBe(true);
    expect(label.endsWith("…")).toBe(true);
    expect(label.length).toBeLessThan(70);
  });
});
