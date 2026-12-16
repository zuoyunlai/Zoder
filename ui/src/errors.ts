import { translate } from "./i18n";

const CREDITS_EXHAUSTED_COPY =
  "模型服务额度不足，请确认服务商账户余额后重新发送。";
const AUTH_REQUIRED_COPY =
  "需要登录模型服务商，请检查设置中的 API Key 与账户状态后重试。";
const RATE_LIMIT_COPY = "模型服务请求过于频繁（被限流），请稍后重试。";
const CONTEXT_LIMIT_COPY =
  "输入超出模型上下文上限，请压缩上下文或减少附件后重试。";
const NETWORK_ERROR_COPY = "网络连接异常，请检查网络后重试。";
const TURN_FAILED_COPY = "本轮处理失败，请稍后重试。";

const AUTH_REQUIRED_CODE = -32000;

function errorData(error: unknown): unknown {
  return error instanceof Error ? (error as { data?: unknown }).data : undefined;
}

function errorCode(error: unknown): unknown {
  return error instanceof Error ? (error as { code?: unknown }).code : undefined;
}

function isCreditsExhausted(data: unknown, message: string): boolean {
  if (data && typeof data === "object") {
    const reason = (data as { reason?: unknown }).reason;
    if (reason === "credits_exhausted") return true;
  }
  return /add more credits|insufficient balance/i.test(message);
}

function isAuthRequired(code: unknown, message: string): boolean {
  if (code === AUTH_REQUIRED_CODE) return true;
  return /authentication required|invalid api key|incorrect api key/i.test(
    message,
  );
}

function isTurnFailed(data: unknown): boolean {
  return (
    !!data &&
    typeof data === "object" &&
    (data as { reason?: unknown }).reason === "turn_failed"
  );
}

export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const data = errorData(error);
  // The engine forwards provider errors verbatim in English; show Chinese
  // hints for the recognizable cases instead of stacking the raw JSON reason.
  if (isCreditsExhausted(data, message)) {
    return translate(CREDITS_EXHAUSTED_COPY);
  }
  if (isAuthRequired(errorCode(error), message)) {
    return translate(AUTH_REQUIRED_COPY);
  }
  if (/rate limit|too many requests/i.test(message)) {
    return translate(RATE_LIMIT_COPY);
  }
  if (/maximum context|context length|context window|too many tokens/i.test(message)) {
    return translate(CONTEXT_LIMIT_COPY);
  }
  if (/network error|connection (refused|reset)|ECONNREFUSED|timed out/i.test(message)) {
    return translate(NETWORK_ERROR_COPY);
  }
  if (isTurnFailed(data)) {
    return message.trim() || translate(TURN_FAILED_COPY);
  }
  if (data === undefined || data === null || data === "") {
    return message;
  }
  const detail = typeof data === "string" ? data : JSON.stringify(data);
  return `${message}: ${detail}`;
}
