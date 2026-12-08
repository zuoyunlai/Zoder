import type { ComponentType } from "react";
import type { ToolCallCardProps } from "../components/ToolCallCard";
import { DiffView } from "../components/DiffView";
import { SubagentTasks } from "../components/SubagentTasks";
import { isFeatureEnabled } from "../features";
import { logError } from "../log";
import "./disabled";
import { ExtensionBoundary } from "./ExtensionBoundary";
import { extensionRegistry, type Extension } from "./registry";

export const TOOL_RESULT_BEFORE_OUTPUT = "tool.result.before-output";
export const TOOL_RESULT_AFTER_OUTPUT = "tool.result.after-output";

export interface ToolResultExtension {
  canRender: (props: ToolCallCardProps) => boolean;
  render: ComponentType<ToolCallCardProps>;
}

export function toolNameMatches(
  props: ToolCallCardProps,
  names: readonly string[],
): boolean {
  if (!props.toolName) return false;
  const accepted = new Set(names);
  return (
    accepted.has(props.toolName) ||
    Boolean(
      props.extensionName &&
        accepted.has(`${props.extensionName}__${props.toolName}`),
    )
  );
}

export function registerToolResultExtension(
  extension: Extension<ToolResultExtension>,
): () => void {
  return extensionRegistry.register(extension);
}

export function resolveToolResultExtensions(
  point: string,
  props: ToolCallCardProps,
): Extension<ToolResultExtension>[] {
  return extensionRegistry
    .request<ToolResultExtension>(point)
    .filter((extension) => {
      try {
        return extension.value.canRender(props);
      } catch (error) {
        logError(`extension:${extension.id}`, error);
        return false;
      }
    });
}

export function ToolResultSlot({
  point,
  props,
}: {
  point: string;
  props: ToolCallCardProps;
}) {
  const extensions = resolveToolResultExtensions(point, props);
  if (extensions.length === 0) return null;

  return (
    <>
      {extensions.map((extension) => {
        const Renderer = extension.value.render;
        return (
          <ExtensionBoundary key={extension.id} extensionId={extension.id}>
            <Renderer {...props} />
          </ExtensionBoundary>
        );
      })}
    </>
  );
}

extensionRegistry.register<ToolResultExtension>({
  id: "core.subagent-tasks",
  point: TOOL_RESULT_BEFORE_OUTPUT,
  priority: 20,
  value: {
    canRender: (props) =>
      Boolean(props.subagent) && isFeatureEnabled("SubagentTasks"),
    render: (props) =>
      props.subagent ? <SubagentTasks progress={props.subagent} /> : null,
  },
});

extensionRegistry.register<ToolResultExtension>({
  id: "core.diff",
  point: TOOL_RESULT_AFTER_OUTPUT,
  priority: 10,
  value: {
    canRender: (props) => Boolean(props.diffs?.length),
    render: (props) =>
      props.diffs?.length ? (
        <div className="border-t border-border px-3 py-2">
          {props.diffs.map((diff, index) => (
            <DiffView key={`${diff.path}-${index}`} {...diff} />
          ))}
        </div>
      ) : null,
  },
});
