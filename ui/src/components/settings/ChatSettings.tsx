import { useT } from "../../i18n";
import {
  setDefaultMode,
  setReplyStyle,
  setShowThinking,
  useDefaultMode,
  useReplyStyle,
  useShowThinking,
  type DefaultMode,
  type ReplyStyle,
} from "../../preferences";

const MODES: Array<{ value: DefaultMode; label: string; detail: string }> = [
  {
    value: "auto",
    label: "自主",
    detail: "完整文件修改能力，可自由编辑、创建和删除文件。",
  },
  {
    value: "approve",
    label: "手动",
    detail: "所有工具、扩展和文件修改都需要人工批准。",
  },
  {
    value: "smart_approve",
    label: "智能",
    detail: "根据风险级别智能判断哪些操作需要批准。",
  },
];

const STYLES: Array<{ value: ReplyStyle; label: string; detail: string }> = [
  {
    value: "detailed",
    label: "详细",
    detail: "工具调用默认展开，显示详细信息。",
  },
  {
    value: "compact",
    label: "精简",
    detail: "工具调用默认折叠，只显示所用工具。",
  },
];

export function ChatSettings({
  workspace,
  onConfigureHints,
}: {
  workspace?: string;
  onConfigureHints?: () => void;
}) {
  const t = useT();
  const defaultMode = useDefaultMode();
  const replyStyle = useReplyStyle();
  const showThinking = useShowThinking();

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border p-4">
        <h3 className="text-sm font-medium">{t("默认模式")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("选择新会话使用的默认模式；已有会话保持当前模式。")}
        </p>
        <div className="mt-3 space-y-1">
          {MODES.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setDefaultMode(option.value)}
              className={`flex w-full items-start gap-3 rounded-md px-3 py-2 text-left ${
                defaultMode === option.value ? "bg-muted" : "hover:bg-muted/60"
              }`}
            >
              <span
                className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                  defaultMode === option.value
                    ? "border-primary"
                    : "border-border"
                }`}
              >
                {defaultMode === option.value ? (
                  <span className="h-2 w-2 rounded-full bg-primary" />
                ) : null}
              </span>
              <span>
                <span className="block text-sm">{t(option.label)}</span>
                <span className="block text-xs text-muted-foreground">
                  {t(option.detail)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="flex items-center justify-between gap-3 rounded-lg border border-border p-4">
        <div>
          <h3 className="text-sm font-medium">{t("项目提示（.goosehints）")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {workspace
              ? t("配置当前工作区的 .goosehints，为模型提供额外上下文。")
              : t("请先选择工作区。")}
          </p>
        </div>
        <button
          type="button"
          disabled={!workspace || !onConfigureHints}
          onClick={onConfigureHints}
          className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          {t("配置")}
        </button>
      </section>

      <section className="rounded-lg border border-border p-4">
        <h3 className="text-sm font-medium">{t("回复风格")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("选择工具调用和回复的展示方式。")}
        </p>
        <div className="mt-3 space-y-1">
          {STYLES.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setReplyStyle(option.value)}
              className={`flex w-full items-start gap-3 rounded-md px-3 py-2 text-left ${
                replyStyle === option.value ? "bg-muted" : "hover:bg-muted/60"
              }`}
            >
              <span
                className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                  replyStyle === option.value
                    ? "border-primary"
                    : "border-border"
                }`}
              >
                {replyStyle === option.value ? (
                  <span className="h-2 w-2 rounded-full bg-primary" />
                ) : null}
              </span>
              <span>
                <span className="block text-sm">{t(option.label)}</span>
                <span className="block text-xs text-muted-foreground">
                  {t(option.detail)}
                </span>
              </span>
            </button>
          ))}
          <label className="mt-2 flex items-center justify-between gap-3 rounded-md px-3 py-2 text-sm">
            <span>{t("显示思考过程")}</span>
            <select
              aria-label={t("显示思考过程")}
              value={showThinking ? "expand" : "collapse"}
              onChange={(event) =>
                setShowThinking(event.target.value === "expand")
              }
              className="rounded-md border border-input bg-background px-2 py-1 text-xs"
            >
              <option value="collapse">{t("折叠")}</option>
              <option value="expand">{t("展开")}</option>
            </select>
          </label>
        </div>
      </section>
    </div>
  );
}
