import { expect, test } from "@playwright/test";
import { BRIDGE_AGENT_WS_URL } from "./ports.mjs";

/**
 * External-backend path (EB T024): the bridge server (`fake-agent.mjs
 * --bridge-stdio`, on `BRIDGE_AGENT_PORT`) relays the WS frames to a real
 * `--stdio` child — the same shape the desktop bridge produces for a
 * third-party ACP agent.
 *
 * The stdio agent is deliberately non-goose: `agentInfo.name` is not `"goose"`,
 * it advertises no session list/delete and answers every other method with
 * JSON-RPC `-32601`.
 *
 * Every case fails if the UI silently falls back to the default goose
 * stand-in: case 1 pins a reply only the child can produce (the default fake's
 * answer is fixed), case 2 expects goose-only surfaces hidden, and case 3
 * expects a child death the default fake never causes.
 */
const bootstrap = `/?acp=${BRIDGE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

const composerPlaceholder = "发送消息，/ 调用指令";

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("core chat works against a minimal stdio agent", async ({ page }) => {
  await page.getByRole("button", { name: /^新建会话/ }).click();
  const composer = page.getByPlaceholder(composerPlaceholder);
  // A prompt only the child can answer: the default fake always replies
  // `你好` + `完成` whatever it is sent, so `stdin-check完成` can only come
  // from the stdio child relayed through the bridge.
  await composer.fill("stdin-check");
  await composer.press("Enter");

  // Deterministic reply from the child: prompt text + 完成, streamed back
  // through the relay as an agent_message_chunk.
  await expect(page.getByText("stdin-check完成")).toBeVisible();
});

test("goose-only surfaces hide after a -32601 probe", async ({ page }) => {
  await page.getByRole("button", { name: /^新建会话/ }).click();

  // Core conversation is usable ...
  await expect(page.getByPlaceholder(composerPlaceholder)).toBeVisible();

  // Outside Tauri the workspace ledger and companion probes must not call IPC.
  await expect(
    page.getByText("Cannot read properties of undefined (reading 'invoke')"),
  ).toHaveCount(0);

  // A backend that omits `_meta.goose` is unknown, not hidden by name. Opening
  // a goose-only settings page and issuing its action probes the capability;
  // the fake answers -32601, so the action fails cleanly and the surface swaps
  // to the unsupported notice on the same render.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await palette.getByLabel("搜索命令").fill("诊断");
  await palette.getByRole("option").first().click();

  const generate = page.getByRole("button", { name: "生成摘要" });
  await expect(generate).toBeEnabled();
  await generate.click();
  await expect(page.getByText("当前后端不支持该功能")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "生成摘要" }),
  ).toHaveCount(0);
});

test("desktop-only settings explain browser mode without IPC errors", async ({
  page,
}) => {
  await page.getByRole("button", { name: /^新建会话/ }).click();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await palette.getByLabel("搜索命令").fill("Agent");
  await palette.getByRole("option").first().click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  const cases: Array<[string, string]> = [
    ["Agent", "浏览器模式无法编辑引擎设置，请在桌面端操作。"],
    ["隐私", "浏览器模式无法编辑脱敏规则，请在桌面端操作。"],
    ["提示词", "浏览器模式无法编辑提示词，请在桌面端操作。"],
    ["日志", "诊断日志仅在桌面端可用"],
    ["文件快照", "文件快照仅在桌面端可用"],
    ["聊天", "语音输入设置仅在桌面端可用"],
  ];
  for (const [section, message] of cases) {
    await dialog
      .getByRole("button", { name: section, exact: true })
      .click();
    await expect(dialog.getByText(message)).toBeVisible();
    await expect(
      page.getByText("Cannot read properties of undefined (reading 'invoke')"),
    ).toHaveCount(0);
  }
});

test("surfaces a child death and retries", async ({ page }) => {
  await page.getByRole("button", { name: /^新建会话/ }).click();
  const composer = page.getByPlaceholder(composerPlaceholder);
  await composer.fill("你好");
  await composer.press("Enter");
  await expect(page.getByText("你好完成")).toBeVisible();

  // The relay kills its stdio child for this prompt, which closes the socket —
  // a real upstream death, not a fake error frame.
  await composer.fill("disconnect");
  await composer.press("Enter");

  // One retry block, re-located on every attempt: the banner is the short-lived
  // surface (the store auto-reconnects after ~1 s and the alert renders 重连
  // only while `status === "error"`), and the transcript line is durable
  // evidence that the interrupted turn was recorded and the last reply marked
  // as stopped by the drop. Asserting the banner first and the transcript only
  // once the alert is already in hand keeps the clock off the tight surface,
  // and each attempt keeps its own timeouts short: a single attempt that waits
  // out the default 5 s would spend the whole `toPass` budget before the first
  // retry, so a loaded machine would get no second look at the alert.
  await expect(async () => {
    const banner = page
      .getByRole("alert")
      .filter({ has: page.getByRole("button", { name: "重连" }) });
    // Its text is the ACP SDK's own close reason, which is also the reason the
    // in-flight prompt is rejected with (no localized wrapper here).
    await expect(banner).toContainText("ACP connection closed", {
      timeout: 750,
    });
    await expect(page.getByText("连接已断开，正在重连…")).toBeVisible({
      timeout: 750,
    });
    await banner.getByRole("button", { name: "重连" }).click({ timeout: 750 });
  }).toPass({ timeout: 5_000 });

  // Wait for the redial to settle. The fresh child answers `session/list` with
  // -32601 again, which the compat baseline records in the error slot
  // (`loadSessions` failure only writes `error`), so this string comes from the
  // fake's own error message and is the post-reconnect steady state.
  await expect(
    page.getByRole("alert").filter({ hasText: "Method not found" }),
  ).toBeVisible();

  await page.getByRole("button", { name: /^新建会话/ }).click();
  await composer.fill("重试");
  await composer.press("Enter");

  await expect(page.getByText("重试完成")).toBeVisible();
});
