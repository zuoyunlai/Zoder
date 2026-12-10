import type { ShortcutCommandMeta } from "./types";

/**
 * First-release default bindings (FR-002). Pure metadata: rows whose action lands
 * in a later task still appear here, so this table stays the single source that
 * the dispatcher, the palette and the settings page all read.
 */
export const DEFAULT_SHORTCUT_COMMANDS: readonly ShortcutCommandMeta[] = [
  {
    id: "app.settings",
    scope: "global",
    defaultBindings: [{ key: ",", ctrl: true }],
    allowInInput: true,
    labelKey: "设置",
    categoryKey: "通用",
  },
  {
    id: "session.new",
    scope: "global",
    defaultBindings: [{ key: "n", ctrl: true }],
    allowInInput: true,
    labelKey: "新建会话",
    categoryKey: "会话",
  },
  {
    id: "palette.open",
    scope: "global",
    defaultBindings: [{ key: "k", ctrl: true }],
    allowInInput: true,
    labelKey: "命令面板",
    categoryKey: "通用",
  },
  {
    id: "chat.find",
    scope: "chat",
    defaultBindings: [{ key: "f", ctrl: true }],
    allowInInput: true,
    labelKey: "查找",
    categoryKey: "会话",
  },
  {
    id: "dock.terminal",
    scope: "global",
    defaultBindings: [{ key: "j", ctrl: true }],
    allowInInput: true,
    labelKey: "终端",
    categoryKey: "视图",
  },
  {
    id: "dock.files",
    scope: "global",
    defaultBindings: [{ key: "e", ctrl: true, shift: true }],
    allowInInput: true,
    labelKey: "文件",
    categoryKey: "视图",
  },
  {
    id: "sidebar.toggle",
    scope: "global",
    defaultBindings: [{ key: "b", ctrl: true }],
    labelKey: "切换左侧栏",
    categoryKey: "视图",
  },
  {
    id: "session.prev",
    scope: "global",
    defaultBindings: [{ key: "ArrowUp", alt: true }],
    labelKey: "上一个会话",
    categoryKey: "导航",
  },
  {
    id: "session.next",
    scope: "global",
    defaultBindings: [{ key: "ArrowDown", alt: true }],
    labelKey: "下一个会话",
    categoryKey: "导航",
  },
  {
    id: "session.stop",
    scope: "global",
    defaultBindings: [{ key: "Escape" }],
    labelKey: "停止生成",
    categoryKey: "会话",
  },
  {
    id: "terminal.new-tab",
    scope: "terminal",
    defaultBindings: [{ key: "t", ctrl: true, shift: true }],
    allowInTerminal: true,
    labelKey: "新建终端标签",
    categoryKey: "终端",
  },
  {
    id: "terminal.close-tab",
    scope: "terminal",
    defaultBindings: [{ key: "w", ctrl: true, shift: true }],
    allowInTerminal: true,
    labelKey: "关闭终端标签",
    categoryKey: "终端",
  },
  {
    id: "session.rename",
    scope: "global",
    defaultBindings: [{ key: "F2" }],
    labelKey: "重命名会话",
    categoryKey: "会话",
  },
];
