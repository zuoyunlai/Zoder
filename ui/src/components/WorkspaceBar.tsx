import { workspaceName } from "../workspace";

export interface WorkspaceBarProps {
  workspace: string;
  disabled: boolean;
  onPick: () => void;
}

export function WorkspaceBar({
  workspace,
  disabled,
  onPick,
}: WorkspaceBarProps) {
  const name = workspace ? workspaceName(workspace) : "未选择项目";

  return (
    <button
      type="button"
      onClick={onPick}
      disabled={disabled}
      title={disabled ? "生成中或浏览器模式不可切换" : workspace}
      className="flex min-w-0 items-center gap-2 rounded-md border border-border px-3 py-1 text-sm disabled:opacity-50"
    >
      <span className="max-w-48 truncate font-medium">{name}</span>
      <span className="shrink-0 text-xs text-muted-foreground">选择项目</span>
    </button>
  );
}
