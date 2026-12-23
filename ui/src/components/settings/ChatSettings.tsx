import { useEffect, useState } from "react";
import { errorText as errorMessage } from "../../errors";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { useT } from "../../i18n";
import { useCapability } from "../../backendCapabilities";
import { useAppStore } from "../../state/store";
import {
  getDictationProvider,
  setDefaultMode,
  usePromptLanguage,
  type PromptLanguage,
  setDictationProvider,
  setGuardrailsEnabled,
  setModelStatusLineEnabled,
  setNextQuestionEnabled,
  setToolCallTitlesEnabled,
  setReplyStyle,
  setSessionBudgetUsd,
  setShowThinking,
  setSpellCheckEnabled,
  setTurnBudgetUsd,
  useDefaultMode,
  useDictationProvider,
  useGuardrailsEnabled,
  useModelStatusLineEnabled,
  useNextQuestionEnabled,
  useToolCallTitlesEnabled,
  useReplyStyle,
  useSessionBudgetUsd,
  useShowThinking,
  useSpellCheckEnabled,
  useTurnBudgetUsd,
  type DefaultMode,
  type DictationProviderChoice,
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

const PROMPT_LANGUAGES: Array<{ value: PromptLanguage; label: string }> = [
  { value: "off", label: "关闭（由模型决定）" },
  { value: "ui", label: "跟随界面" },
  { value: "zh", label: "中文" },
  { value: "en", label: "英文" },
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

const SILICONFLOW_DEFAULTS = {
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "FunAudioLLM/SenseVoiceSmall",
};

interface VoiceSettings {
  baseUrl: string;
  model: string;
  hasKey: boolean;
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
  const promptLanguage = usePromptLanguage();
  const promptCapability = useCapability("systemPrompt");
  const setPromptLanguage = useAppStore(
    (state) => state.setPromptLanguage,
  );
  const modelStatusLine = useModelStatusLineEnabled();
  const toolCallTitles = useToolCallTitlesEnabled();
  const nextQuestion = useNextQuestionEnabled();
  const spellCheck = useSpellCheckEnabled();
  const guardrailsEnabled = useGuardrailsEnabled();
  const sessionBudgetUsd = useSessionBudgetUsd();
  const turnBudgetUsd = useTurnBudgetUsd();
  const dictationProvider = useDictationProvider();
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>({
    baseUrl: "",
    model: "",
    hasKey: false,
  });
  const [voiceKey, setVoiceKey] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  useEffect(() => {
    if (!getPlatformCapabilities().desktop) return;
    let cancelled = false;
    invoke<VoiceSettings>("read_voice_settings")
      .then((settings) => {
        if (cancelled) return;
        const needsPreset =
          getDictationProvider() === "siliconflow" &&
          !settings.baseUrl &&
          !settings.model;
        const next = needsPreset
          ? {
              ...settings,
              baseUrl: SILICONFLOW_DEFAULTS.baseUrl,
              model: SILICONFLOW_DEFAULTS.model,
            }
          : settings;
        setVoiceSettings(next);
        if (needsPreset) {
          void invoke("save_voice_settings", {
            baseUrl: next.baseUrl,
            model: next.model,
          }).catch(() => undefined);
        }
      })
      .catch((loadError) => {
        if (!cancelled) setVoiceError(errorMessage(loadError));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function saveVoiceFields(baseUrl: string, model: string) {
    const trimmedBaseUrl = baseUrl.trim();
    if (
      trimmedBaseUrl &&
      !/^https?:\/\/\S+$/i.test(trimmedBaseUrl)
    ) {
      setVoiceMessage(null);
      setVoiceError(t("接口地址格式无效"));
      return;
    }
    setVoiceBusy(true);
    setVoiceError(null);
    setVoiceMessage(null);
    try {
      await invoke("save_voice_settings", {
        baseUrl: trimmedBaseUrl,
        model: model.trim(),
      });
      setVoiceMessage(t("语音识别设置已保存"));
    } catch (saveError) {
      setVoiceError(errorMessage(saveError));
    } finally {
      setVoiceBusy(false);
    }
  }

  function selectDictationProvider(value: DictationProviderChoice) {
    setDictationProvider(value);
    setVoiceError(null);
    setVoiceMessage(null);
    if (value === "siliconflow") {
      const next = {
        ...voiceSettings,
        baseUrl: SILICONFLOW_DEFAULTS.baseUrl,
        model: SILICONFLOW_DEFAULTS.model,
      };
      setVoiceSettings(next);
      void saveVoiceFields(next.baseUrl, next.model);
    }
  }

  async function saveVoiceKey() {
    const key = voiceKey.trim();
    if (!key) return;
    const replacing = voiceSettings.hasKey;
    setVoiceBusy(true);
    setVoiceError(null);
    setVoiceMessage(null);
    try {
      await invoke("set_voice_key", { key });
      setVoiceKey("");
      setVoiceSettings((previous) => ({ ...previous, hasKey: true }));
      setVoiceMessage(
        replacing
          ? t("语音识别 API Key 已保存，重启应用后生效")
          : t("语音识别 API Key 已保存"),
      );
    } catch (saveError) {
      setVoiceError(errorMessage(saveError));
    } finally {
      setVoiceBusy(false);
    }
  }

  async function clearVoiceKey() {
    if (!window.confirm(t("清除语音识别 API Key？"))) return;
    setVoiceBusy(true);
    setVoiceError(null);
    setVoiceMessage(null);
    try {
      await invoke("clear_voice_key");
      setVoiceSettings((previous) => ({ ...previous, hasKey: false }));
      setVoiceMessage(t("语音识别 API Key 已清除，重启应用后生效"));
    } catch (clearError) {
      setVoiceError(errorMessage(clearError));
    } finally {
      setVoiceBusy(false);
    }
  }

  function resetChat() {
    if (!window.confirm(`${t("恢复默认设置")}?`)) return;
    setDefaultMode("smart_approve");
    setReplyStyle("compact");
    setShowThinking(false);
    setSpellCheckEnabled(true);
    setGuardrailsEnabled(true);
    setSessionBudgetUsd(null);
    setTurnBudgetUsd(null);
    setDictationProvider("siliconflow");
    const next = {
      ...voiceSettings,
      baseUrl: SILICONFLOW_DEFAULTS.baseUrl,
      model: SILICONFLOW_DEFAULTS.model,
    };
    setVoiceSettings(next);
    void saveVoiceFields(next.baseUrl, next.model);
  }

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-background/60 p-4">
        <h3 className="text-sm font-medium">{t("默认模式")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("选择新会话使用的默认模式；已有会话保持当前模式。")}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "该默认模式仅作用于 goose（内置）；外部 CLI 使用其自身的权限模式。",
          )}
        </p>
        <div className="mt-3 space-y-1">
          {MODES.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setDefaultMode(option.value)}
              className={`flex w-full items-start gap-3 rounded-md px-3 py-2 text-left ${
                defaultMode === option.value ? "bg-muted" : "hover:bg-accent/60"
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

      <section className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background/60 p-4">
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

      <section className="rounded-lg border border-border bg-background/60 p-4">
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
                replyStyle === option.value ? "bg-muted" : "hover:bg-accent/60"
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

      <section className="rounded-lg border border-border bg-background/60 p-4">
        <h3 className="text-sm font-medium">{t("思考与回复语言")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            promptCapability === "off"
              ? "当前后端不支持设置回复与思考语言，由模型自行决定。"
              : promptCapability === "unknown"
                ? "当前后端未声明该语言设置能力，是否生效由模型决定。"
                : "作为偏好提示发送给模型，是否生效由模型决定。不会翻译已有思考内容。",
          )}
        </p>
        <select
          aria-label={t("思考与回复语言")}
          value={promptLanguage}
          disabled={promptCapability !== "on"}
          onChange={(event) =>
            void setPromptLanguage(event.target.value as PromptLanguage)
          }
          className="mt-3 w-full max-w-xs rounded-md border border-input bg-background p-2 text-sm disabled:opacity-50"
        >
          {PROMPT_LANGUAGES.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      </section>

      <section className="rounded-lg border border-border bg-background/60 p-4">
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

      <section className="rounded-lg border border-border bg-background/60 p-4">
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

      <section className="rounded-lg border border-border bg-background/60 p-4">
        <h3 className="text-sm font-medium">{t("输入建议")}</h3>
        <label className="mt-3 flex items-center justify-between gap-3 text-sm">
          <span>{t("每轮结束后建议下一个问题")}</span>
          <input
            type="checkbox"
            checked={nextQuestion}
            onChange={(event) =>
              setNextQuestionEnabled(event.target.checked)
            }
            className="h-4 w-4 accent-primary"
          />
        </label>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "额外调用当前模型生成一条建议，可能产生费用；不计入会话成本。",
          )}
        </p>
      </section>

      <section className="rounded-lg border border-border bg-background/60 p-4">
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
          {!getPlatformCapabilities().desktop ? (
            <p className="text-[11px] text-muted-foreground">
              {t("语音输入设置仅在桌面端可用")}
            </p>
          ) : (
          <div className="space-y-2">
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>{t("语音输入提供商")}</span>
              <select
                aria-label={t("语音输入提供商")}
                value={dictationProvider}
                onChange={(event) =>
                  selectDictationProvider(
                    event.target.value as DictationProviderChoice,
                  )
                }
                className="rounded-md border border-input bg-background px-2 py-1 text-xs"
              >
                <option value="siliconflow">{t("硅基流动")}</option>
                <option value="custom">{t("自定义 OpenAI 兼容")}</option>
                <option value="model">{t("当前聊天模型")}</option>
              </select>
            </label>
            {dictationProvider === "model" ? (
              <p className="text-[11px] text-muted-foreground">
                {t("使用当前聊天模型转写，模型需支持音频输入。")}
              </p>
            ) : (
              <div className="space-y-2 rounded-md border border-border/60 p-3">
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>{t("接口地址")}</span>
                  <input
                    aria-label={t("接口地址")}
                    value={voiceSettings.baseUrl}
                    onChange={(event) =>
                      setVoiceSettings((previous) => ({
                        ...previous,
                        baseUrl: event.target.value,
                      }))
                    }
                    className="w-64 rounded-md border border-input bg-background px-2 py-1 text-xs"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>{t("识别模型")}</span>
                  <input
                    aria-label={t("识别模型")}
                    value={voiceSettings.model}
                    onChange={(event) =>
                      setVoiceSettings((previous) => ({
                        ...previous,
                        model: event.target.value,
                      }))
                    }
                    className="w-64 rounded-md border border-input bg-background px-2 py-1 text-xs"
                  />
                </label>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={voiceBusy}
                    onClick={() =>
                      void saveVoiceFields(
                        voiceSettings.baseUrl,
                        voiceSettings.model,
                      )
                    }
                    className="rounded-md border border-border px-3 py-1.5 text-xs disabled:opacity-50"
                  >
                    {t("保存")}
                  </button>
                </div>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>{t("语音识别 API Key")}</span>
                  <input
                    type="password"
                    aria-label={t("语音识别 API Key")}
                    value={voiceKey}
                    onChange={(event) => setVoiceKey(event.target.value)}
                    placeholder={
                      voiceSettings.hasKey
                        ? t("语音识别 API Key 已存在，输入新值可替换。")
                        : t("输入 API 密钥")
                    }
                    className="w-64 rounded-md border border-input bg-background px-2 py-1 text-xs"
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={voiceBusy || !voiceKey.trim()}
                    onClick={() => void saveVoiceKey()}
                    className="rounded-md border border-border px-3 py-1.5 text-xs disabled:opacity-50"
                  >
                    {t("保存密钥")}
                  </button>
                  {voiceSettings.hasKey ? (
                    <button
                      type="button"
                      disabled={voiceBusy}
                      onClick={() => void clearVoiceKey()}
                      className="rounded-md border border-border px-3 py-1.5 text-xs disabled:opacity-50"
                    >
                      {t("清除密钥")}
                    </button>
                  ) : null}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {dictationProvider === "siliconflow"
                    ? t("SenseVoiceSmall 免费，需在硅基流动控制台完成实名认证。")
                    : t(
                        "填写兼容 OpenAI /audio/transcriptions 的服务地址，例如 https://api.siliconflow.cn/v1。",
                      )}
                </p>
              </div>
            )}
            {voiceError ? (
              <p className="text-[11px] text-destructive">{voiceError}</p>
            ) : null}
            {voiceMessage ? (
              <p className="text-[11px] text-muted-foreground">{voiceMessage}</p>
            ) : null}
          </div>
          )}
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
