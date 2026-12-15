import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
});

test("opens settings with Ctrl+, and closes it with Escape", async ({
  page,
}) => {
  await page.keyboard.press("Control+Comma");
  const settings = page.getByRole("dialog", { name: "设置" });
  await expect(settings).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
});

test("toggles the command palette with Ctrl+K in both directions", async ({
  page,
}) => {
  const palette = page.getByRole("dialog", { name: "命令面板" });

  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();

  // The palette focuses its search field on open; the second Ctrl+K is pressed
  // from inside that input, where the global command still applies (FR-010).
  await expect(palette.getByLabel("搜索命令")).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(palette).toHaveCount(0);
});

test("Escape in a stacked overlay closes only the top layer", async ({
  page,
}) => {
  await page.keyboard.press("Control+Comma");
  const settings = page.getByRole("dialog", { name: "设置" });
  await expect(settings).toBeVisible();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await expect(palette).toBeVisible();
  await expect(palette.getByLabel("搜索命令")).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(settings).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
});

test("starts a new empty session with Ctrl+N", async ({ page }) => {
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("你好");
  await composer.press("Enter");
  await expect(page.getByText("你好完成")).toBeVisible();

  // A draft typed in the old session must not follow the shortcut into the new one.
  await composer.fill("未发送的草稿");
  await page.keyboard.press("Control+n");

  // The sidebar list is server-backed, so a draft session that has never sent a
  // prompt has no row to count; the fresh, empty composer is the observable proof.
  await expect(page.getByText("你好完成")).toHaveCount(0);
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue("");
});

test("opens the terminal dock with Ctrl+J in the browser subset", async ({
  page,
}) => {
  // The Terminal feature is off by default, and FR-012 keeps dock.terminal
  // unavailable while it is off; enable it the way the settings page persists it.
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "zoder.features",
      JSON.stringify({ version: 1, values: { Terminal: true } }),
    );
  });
  await page.reload();
  await page.getByRole("button", { name: "新建会话", exact: true }).click();

  await page.keyboard.press("Control+j");
  await expect(page.getByText("终端仅桌面端可用")).toBeVisible();
});

test("keeps the composer text while the palette opens and closes over it", async ({
  page,
}) => {
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.click();
  await page.keyboard.type("abc");
  await expect(composer).toHaveValue("abc");

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await expect(palette).toBeVisible();
  await expect(palette.getByLabel("搜索命令")).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(composer).toHaveValue("abc");
});

test("stops the running turn with Escape once focus leaves the composer", async ({
  page,
}) => {
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("hold");
  await composer.press("Enter");

  const streaming = page.getByPlaceholder("输入消息，本轮结束后发送");
  await expect(streaming).toBeVisible();
  const stop = page.getByRole("button", { name: "停止" });
  await expect(stop).toBeVisible();

  // session.stop has no `allowInInput` (TECH.md:64), so Escape only reaches the
  // dispatcher once focus is outside the editor.
  await page.getByTestId("message-list").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("Escape");

  await expect(stop).toHaveCount(0);
  await expect(streaming).toHaveCount(0);
});
