import { translate } from "./i18n";

const AUTO_COMPACT_THRESHOLD =
  /^Exceeded auto-compact threshold of (\d+)k tokens\. Performing auto-compaction\.\.\.$/;
const LOCAL_MODEL_LOADING = /^Loading local model (.+)\.\.\.$/;
const GOAL_NUDGE = /^Goal: (.+)$/;
const GRIND_NUDGE = /^Grind: (.+)$/;
const STOP_HOOK_BLOCKED = /^Stop hook `([^`]+)` blocked ending this turn\.$/;
const STOP_HOOK_BLOCK_CAP =
  /^Stop hooks blocked the turn from ending more than (\d+) consecutive times/;

// Engine notices arrive as English prose via status_message; localize the known
// ones for display and leave hook/tool output untouched.
export function localizeEngineNotice(text: string): string {
  const threshold = AUTO_COMPACT_THRESHOLD.exec(text);
  if (threshold) {
    return translate("已超过自动压缩阈值（{tokens}k tokens），正在压缩上下文…", {
      tokens: Number(threshold[1]),
    });
  }
  if (text === "Compacting the conversation...") {
    return translate("正在压缩上下文…");
  }
  if (text === "Compaction complete") {
    return translate("上下文压缩完成");
  }
  const loading = LOCAL_MODEL_LOADING.exec(text);
  if (loading) {
    return translate("正在加载本地模型 {model}…", { model: loading[1] });
  }
  const goal = GOAL_NUDGE.exec(text);
  if (goal) {
    return translate("目标：{goal}", { goal: goal[1] });
  }
  const grind = GRIND_NUDGE.exec(text);
  if (grind) {
    return translate("持续目标：{goal}", { goal: grind[1] });
  }
  const blocked = STOP_HOOK_BLOCKED.exec(text);
  if (blocked) {
    return translate("停止钩子「{plugin}」阻止了本轮结束。", {
      plugin: blocked[1],
    });
  }
  const blockCap = STOP_HOOK_BLOCK_CAP.exec(text);
  if (blockCap) {
    return translate(
      "停止钩子连续超过 {times} 次阻止本轮结束，已强制结束以避免死循环。可设置 GOOSE_STOP_HOOK_BLOCK_CAP 提高上限。",
      { times: Number(blockCap[1]) },
    );
  }
  return text;
}
