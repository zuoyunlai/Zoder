import { useT } from "../../i18n";
import { Server } from "lucide-react";

export function RemoteWorkspaceSettings() {
  const t = useT();

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Server className="h-4 w-4 text-muted-foreground" />
          {t("远程工作区")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("配置到远程后端的 SSH 连接")}
        </p>
      </div>

      <p className="text-xs text-muted-foreground">
        {t("远程工作区功能即将推出，届时可在此处管理连接配置。")}
      </p>
    </div>
  );
}
