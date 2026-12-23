import type { Language } from "./i18n";
import { translate } from "./i18n";

export interface ToolTitleSource {
  title: string;
  toolName?: string;
  extensionName?: string;
  rawInput?: Record<string, unknown>;
  toolKind?: string;
}

type ToolAction =
  | "read"
  | "edit"
  | "write"
  | "delete"
  | "move"
  | "list"
  | "search"
  | "execute"
  | "fetch"
  | "think"
  | "switch_mode";

const TOOL_NAME_ACTIONS: Record<string, ToolAction> = {
  read: "read",
  read_file: "read",
  view: "read",
  view_file: "read",
  open_file: "read",
  file_read: "read",
  edit: "edit",
  edit_file: "edit",
  replace_in_file: "edit",
  str_replace: "edit",
  str_replace_editor: "edit",
  apply_patch: "edit",
  write: "write",
  write_file: "write",
  create_file: "write",
  save_file: "write",
  delete: "delete",
  delete_file: "delete",
  remove_file: "delete",
  move: "move",
  move_file: "move",
  rename_file: "move",
  list: "list",
  list_dir: "list",
  list_files: "list",
  list_directory: "list",
  ls: "list",
  glob: "list",
  find_files: "list",
  search: "search",
  grep: "search",
  ripgrep: "search",
  find_in_files: "search",
  web_search: "search",
  execute: "execute",
  shell: "execute",
  bash: "execute",
  terminal: "execute",
  run_command: "execute",
  execute_command: "execute",
  run_shell_command: "execute",
  fetch: "fetch",
  web_fetch: "fetch",
  browse: "fetch",
  think: "think",
  thinking: "think",
  switch_mode: "switch_mode",
};

const KIND_ACTIONS: Record<string, ToolAction> = {
  read: "read",
  edit: "edit",
  delete: "delete",
  move: "move",
  search: "search",
  execute: "execute",
  fetch: "fetch",
  think: "think",
  switch_mode: "switch_mode",
};

const DETAIL_KEYS: Record<ToolAction, readonly string[]> = {
  read: ["path", "file_path", "filePath", "file", "notebook_path", "target"],
  edit: ["path", "file_path", "filePath", "file", "notebook_path", "target"],
  write: ["path", "file_path", "filePath", "file", "notebook_path", "target"],
  delete: ["path", "file_path", "filePath", "file", "target"],
  move: ["path", "file_path", "filePath", "file", "source", "target"],
  list: ["path", "directory", "dir", "pattern"],
  search: ["pattern", "query", "path", "glob"],
  execute: ["command", "cmd", "script"],
  fetch: ["url", "uri", "query"],
  think: [],
  switch_mode: [],
};

const CJK_PATTERN = /[\u3400-\u9fff]/;
const DETAIL_MAX_LENGTH = 60;

function bareToolName(toolName: string): string {
  const parts = toolName.split("__");
  const last = parts[parts.length - 1] ?? toolName;
  return last.trim().toLowerCase().replace(/[-\s]+/g, "_");
}

function actionFor(source: ToolTitleSource): ToolAction | undefined {
  if (source.toolName) {
    const action = TOOL_NAME_ACTIONS[bareToolName(source.toolName)];
    if (action) return action;
  }
  if (source.toolKind) {
    return KIND_ACTIONS[source.toolKind.toLowerCase()];
  }
  return undefined;
}

function detailFor(
  action: ToolAction,
  rawInput: Record<string, unknown> | undefined,
): string | undefined {
  if (!rawInput) return undefined;
  for (const key of DETAIL_KEYS[action]) {
    const value = rawInput[key];
    if (typeof value !== "string" && typeof value !== "number") continue;
    const firstLine = String(value).split(/\r?\n/)[0]?.trim();
    if (!firstLine) continue;
    return firstLine.length > DETAIL_MAX_LENGTH
      ? `${firstLine.slice(0, DETAIL_MAX_LENGTH - 1)}…`
      : firstLine;
  }
  return undefined;
}

function renderAction(action: ToolAction, detail: string | undefined): string {
  switch (action) {
    case "read":
      return detail
        ? translate("读取 {detail}", { detail })
        : translate("读取文件");
    case "edit":
      return detail
        ? translate("编辑 {detail}", { detail })
        : translate("编辑文件");
    case "write":
      return detail
        ? translate("写入 {detail}", { detail })
        : translate("写入文件");
    case "delete":
      return detail
        ? translate("删除 {detail}", { detail })
        : translate("删除文件");
    case "move":
      return detail
        ? translate("移动 {detail}", { detail })
        : translate("移动路径");
    case "list":
      return detail
        ? translate("列出 {detail}", { detail })
        : translate("列出目录");
    case "search":
      return detail
        ? translate("搜索 {detail}", { detail })
        : translate("搜索");
    case "execute":
      return detail
        ? translate("执行 {detail}", { detail })
        : translate("执行命令");
    case "fetch":
      return detail
        ? translate("访问 {detail}", { detail })
        : translate("访问网络");
    case "think":
      return translate("思考");
    case "switch_mode":
      return translate("切换模式");
  }
}

/**
 * Render a Chinese summary for a tool call from structured ACP fields.
 *
 * Returns the backend title unchanged when the UI is not Chinese, when the
 * title is already Chinese, or when neither the tool name nor the ACP kind
 * identifies a known action. Never guesses from free-form English text.
 */
export function localizedToolTitle(
  source: ToolTitleSource,
  lang: Language,
): string {
  if (lang !== "zh") return source.title;
  if (!source.title.trim()) {
    const action = actionFor(source);
    if (!action) return source.title;
    return renderAction(action, detailFor(action, source.rawInput));
  }
  if (CJK_PATTERN.test(source.title)) return source.title;
  const action = actionFor(source);
  if (!action) return source.title;
  return renderAction(action, detailFor(action, source.rawInput));
}
