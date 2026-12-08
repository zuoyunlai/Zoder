import { afterEach, describe, expect, it, vi } from "vitest";
import { setFeatureEnabled } from "../features";
import {
  registerToolResultExtension,
  resolveToolResultExtensions,
  toolNameMatches,
  TOOL_RESULT_AFTER_OUTPUT,
  TOOL_RESULT_BEFORE_OUTPUT,
} from "./toolResults";

const cardProps = {
  title: "tool",
  status: "completed",
};

describe("tool result extensions", () => {
  afterEach(() => setFeatureEnabled("SubagentTasks", true));

  it("renders the subagent panel before the output when the feature is on", () => {
    const extensions = resolveToolResultExtensions(TOOL_RESULT_BEFORE_OUTPUT, {
      ...cardProps,
      subagent: {
        state: "running",
        total: 1,
        running: 1,
        completed: 0,
        failed: 0,
        tasks: [],
      },
    });

    expect(extensions.map((extension) => extension.id)).toEqual([
      "core.subagent-tasks",
    ]);
  });

  it("skips the subagent panel when the feature is off", () => {
    setFeatureEnabled("SubagentTasks", false);

    expect(
      resolveToolResultExtensions(TOOL_RESULT_BEFORE_OUTPUT, {
        ...cardProps,
        subagent: {
          state: "running",
          total: 1,
          running: 1,
          completed: 0,
          failed: 0,
          tasks: [],
        },
      }),
    ).toEqual([]);
  });

  it("skips an extension whose canRender throws without hiding the others", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dispose = registerToolResultExtension({
      id: "custom.broken",
      point: TOOL_RESULT_AFTER_OUTPUT,
      priority: 100,
      value: {
        canRender: () => {
          throw new Error("bad predicate");
        },
        render: () => null,
      },
    });

    const extensions = resolveToolResultExtensions(TOOL_RESULT_AFTER_OUTPUT, {
      ...cardProps,
      diffs: [{ path: "src/a.ts", newText: "a" }],
    });

    expect(extensions.map((extension) => extension.id)).toEqual(["core.diff"]);
    dispose();
    vi.restoreAllMocks();
  });

  it("matches a renderer by bare or extension-qualified tool name", () => {
    const dispose = registerToolResultExtension({
      id: "custom.read-section",
      point: TOOL_RESULT_AFTER_OUTPUT,
      priority: 100,
      value: {
        canRender: (props) =>
          toolNameMatches(props, ["developer__read_section"]),
        render: () => null,
      },
    });

    const matched = resolveToolResultExtensions(TOOL_RESULT_AFTER_OUTPUT, {
      ...cardProps,
      toolName: "read_section",
      extensionName: "developer",
    });
    const unmatched = resolveToolResultExtensions(TOOL_RESULT_AFTER_OUTPUT, {
      ...cardProps,
      toolName: "read_image",
      extensionName: "developer",
    });

    expect(matched.map((extension) => extension.id)).toContain(
      "custom.read-section",
    );
    expect(unmatched.map((extension) => extension.id)).not.toContain(
      "custom.read-section",
    );
    dispose();
  });

  it("renders diffs after the output only when a diff exists", () => {
    expect(
      resolveToolResultExtensions(TOOL_RESULT_AFTER_OUTPUT, cardProps),
    ).toEqual([]);

    const extensions = resolveToolResultExtensions(TOOL_RESULT_AFTER_OUTPUT, {
      ...cardProps,
      diffs: [{ path: "src/a.ts", oldText: "", newText: "a" }],
    });

    expect(extensions.map((extension) => extension.id)).toEqual(["core.diff"]);
  });
});
