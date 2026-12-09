import { useT } from "../../i18n";
import {
  setDefaultMode,
  setGuardrailsEnabled,
  setModelStatusLineEnabled,
  setToolCallTitlesEnabled,
  setReplyStyle,
  setSessionBudgetUsd,
  setShowThinking,
  setSpellCheckEnabled,
  setTurnBudgetUsd,
  useDefaultMode,
  useGuardrailsEnabled,
  useModelStatusLineEnabled,
  useToolCallTitlesEnabled,
  useReplyStyle,
  useSessionBudgetUsd,
  useShowThinking,
  useSpellCheckEnabled,
  useTurnBudgetUsd,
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

function parseBudgetInput(value: string): number | null {
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  return trimmed && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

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
  const modelStatusLine = useModelStatusLineEnabled();
  const toolCallTitles = useToolCallTitlesEnabled();
  const spellCheck = useSpellCheckEnabled();
  const guardrailsEnabled = useGuardrailsEnabled();
  const sessionBudgetUsd = useSessionBudgetUsd();
  const turnBudgetUsd = useTurnBudgetUsd();

  function resetChat() {
    if (!window.confirm(`${t("恢复默认设置")}?`)) return;
    setDefaultMode("smart_approve");
    setReplyStyle("compact");
    setShowThinking(false);
    setSpellCheckEnabled(true);
    setGuardrailsEnabled(true);
    setSessionBudgetUsd(null);
    setTurnBudgetUsd(null);
  }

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

      <section className="rounded-lg border border-border p-4">
        <h3 className="text-sm font-medium">{t("上下文与成本护栏")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("上下文接近上限或成本超过预算时，在聊天上方显示提示。")}
        </p>
        <div className="mt-3 space-y-3">
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t("启用护栏")}</span>
            <input
              type="checkbox"
              checked={guardrailsEnabled}
              onChange={(event) => setGuardrailsEnabled(event.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t("会话预算（USD）")}</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={sessionBudgetUsd ?? ""}
              onChange={(event) =>
                setSessionBudgetUsd(parseBudgetInput(event.target.value))
              }
              aria-label={t("会话预算（USD）")}
              className="w-28 rounded-md border border-input bg-background px-2 py-1 text-xs"
            />
          </label>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t("单轮预算（USD）")}</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={turnBudgetUsd ?? ""}
              onChange={(event) =>
                setTurnBudgetUsd(parseBudgetInput(event.target.value))
              }
              aria-label={t("单轮预算（USD）")}
              className="w-28 rounded-md border border-input bg-background px-2 py-1 text-xs"
            />
          </label>
          <p className="text-xs text-muted-foreground">
            {t("留空或 0 表示不限制。成本未知时不触发预算提示。")}
          </p>
        </div>
      </section>

      <section className="rounded-lg border border-border p-4">
        <h3 className="text-sm font-medium">{t("模型可见状态")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "每轮向模型附加一行上下文/成本状态。默认关闭；模型可见面变更建议先评测。",
          )}
        </p>
        <label className="mt-3 flex items-center justify-between gap-3 text-sm">
          <span>{t("发送时附加状态行")}</span>
          <input
            type="checkbox"
            checked={modelStatusLine}
            onChange={(event) =>
              setModelStatusLineEnabled(event.target.checked)
            }
            className="h-4 w-4 accent-primary"
          />
        </label>
        <label className="mt-3 flex items-center justify-between gap-3 text-sm">
          <span>{t("为工具调用生成可读标题")}</span>
          <input
            type="checkbox"
            checked={toolCallTitles}
            onChange={(event) =>
              setToolCallTitlesEnabled(event.target.checked)
            }
            className="h-4 w-4 accent-primary"
          />
        </label>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {t(
            "标题由后台模型异步生成，会多一次模型调用；关闭后使用原始命令作为标题，便于对比评测。",
          )}
        </p>
      </section>

      <section className="rounded-lg border border-border p-4">
        <h3 className="text-sm font-medium">{t("输入与安全")}</h3>
        <div className="mt-3 space-y-3">
          <label className="flex items-center justify-between gap-3 text-sm">
            <span className="flex items-center gap-2">
              {t("实时语音")}
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {t("暂不支持")}
              </span>
            </span>
            <input type="checkbox" disabled className="h-4 w-4" />
          </label>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span className="flex items-center gap-2">
              {t("语音输入提供商")}
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {t("暂不支持")}
              </span>
            </span>
            <select
              disabled
              aria-label={t("语音输入提供商")}
              className="rounded-md border border-input bg-background px-2 py-1 text-xs text-muted-foreground"
            >
              <option>{t("已禁用")}</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t("启用拼写检查")}</span>
            <input
              type="checkbox"
              checked={spellCheck}
              onChange={(event) =>
                setSpellCheckEnabled(event.target.checked)
              }
              className="h-4 w-4 accent-primary"
            />
          </label>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span className="flex items-center gap-2">
              {t("启用提示注入检测")}
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {t("暂不支持")}
              </span>
            </span>
            <input type="checkbox" disabled className="h-4 w-4" />
          </label>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={resetChat}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
        >
          {t("恢复默认设置")}
        </button>
      </div>
    </div>
  );
}
