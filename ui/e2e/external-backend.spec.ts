import { expect, test } from "@playwright/test";

/**
 * External-backend path (EB T024): the port 4400 server is `fake-agent.mjs
 * --bridge-stdio`, which relays the WS frames to a real `--stdio` child — the
 * same shape the desktop bridge produces for a third-party ACP agent.
 *
 * The stdio agent is deliberately non-goose: `agentInfo.name` is not `"goose"`,
 * it advertises no session list/delete and answers every other method with
 * JSON-RPC `-32601`.
 */
const bootstrap =
  "/?acp=ws://127.0.0.1:4400/acp&token=test-token&cwd=C%3A%5C";

const composerPlaceholder = "发送消息，/ 调用指令";

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("core chat works against a minimal stdio agent", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder(composerPlaceholder);
  await composer.fill("你好");
  await composer.press("Enter");

  // Deterministic reply from the child: prompt text + 完成, streamed back
  // through the relay as an agent_message_chunk.
  await expect(page.getByText("你好完成")).toBeVisible();
  await expect(page.getByText("你好").first()).toBeVisible();
});

test("goose-only surfaces stay hidden for a non-goose agent", async ({
  page,
}) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();

  // Core conversation is usable ...
  await expect(page.getByPlaceholder(composerPlaceholder)).toBeVisible();

  // ... while the MCP section is gated on the goose-only `tools` family
  // (backendCapabilities: gooseExtension -> off unless agentInfo.name is
  // "goose"). Its settings page swaps the editable list for UnsupportedNotice.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await palette.getByLabel("搜索命令").fill("mcp");
  await palette.getByRole("option").first().click();

  await expect(page.getByText("当前后端不支持该功能")).toBeVisible();
  await expect(page.getByText("还没有配置 MCP 服务器。")).toHaveCount(0);
});

test("surfaces a child death and retries", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder(composerPlaceholder);
  await composer.fill("你好");
  await composer.press("Enter");
  await expect(page.getByText("你好完成")).toBeVisible();

  // The relay kills its stdio child for this prompt, which closes the socket —
  // a real upstream death, not a fake error frame.
  await composer.fill("disconnect");
  await composer.press("Enter");

  // Durable evidence in the transcript: the interrupted turn is recorded and
  // the last reply is marked as stopped by the drop.
  await expect(page.getByText("连接已断开，正在重连…")).toBeVisible();

  // The connection banner carries the failure plus the browser build's retry
  // affordance. Its text is the ACP SDK's own close reason, which is also the
  // reason the in-flight prompt is rejected with (no localized wrapper here).
  const banner = page
    .getByRole("alert")
    .filter({ has: page.getByRole("button", { name: "重连" }) });
  await expect(banner).toContainText("ACP connection closed");
  await banner.getByRole("button", { name: "重连" }).click();

  // Wait for the redial to settle. The fresh child answers `session/list` with
  // -32601 again, which the compat baseline records in the error slot
  // (`loadSessions` failure only writes `error`), so this string comes from the
  // fake's own error message and is the post-reconnect steady state.
  await expect(
    page.getByRole("alert").filter({ hasText: "Method not found" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await composer.fill("重试");
  await composer.press("Enter");

  await expect(page.getByText("重试完成")).toBeVisible();
});
