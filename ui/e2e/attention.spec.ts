import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("keeps a background permission pending and activates it from the inbox", async ({
  page,
}) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("background");
  await page.keyboard.press("Enter");

  await expect(page.getByRole("dialog")).toBeHidden();

  const bell = page.getByRole("button", { name: /通知/ });
  await expect(bell.getByText("1")).toBeVisible();

  await bell.click();
  await page
    .getByRole("dialog", { name: /通知/ })
    .getByText("rm -rf temp")
    .click();

  await expect(page.getByRole("dialog", { name: "需要审批" })).toBeVisible();
  await page.getByRole("button", { name: "允许一次" }).click();

  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(bell.getByText("1")).toBeHidden();
});

test("adds a completed notification for a background run", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("background-done");
  await page.keyboard.press("Enter");

  await page
    .getByRole("button", { name: /Fake 会话/ })
    .first()
    .click();

  const bell = page.getByRole("button", { name: /通知/ });
  await expect(bell.getByText("1")).toBeVisible({ timeout: 5000 });

  await bell.click();
  const panel = page.getByRole("dialog", { name: "通知" });
  await expect(panel.getByText("会话已完成")).toBeVisible();
});

test("restores completed notifications after reload", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("background-done");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /Fake 会话/ }).first().click();

  const bell = page.getByRole("button", { name: /通知/ });
  await expect(bell.getByText("1")).toBeVisible({ timeout: 5000 });

  await page.reload();

  const reloadedBell = page.getByRole("button", { name: /通知/ });
  await expect(reloadedBell.getByText("1")).toBeVisible();
  await reloadedBell.click();
  await expect(
    page.getByRole("dialog", { name: "通知" }).getByText("会话已完成"),
  ).toBeVisible();
});

test("adds an error notification for a background failure", async ({
  page,
}) => {
  await page.getByRole("button", { name: /Fake 会话/ }).first().click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("background-error");
  await page.keyboard.press("Enter");

  await page.getByRole("button", { name: "新建会话", exact: true }).click();

  const bell = page.getByRole("button", { name: /通知/ });
  await expect(bell.getByText("1")).toBeVisible({ timeout: 5000 });

  await bell.click();
  const panel = page.getByRole("dialog", { name: "通知" });
  await expect(panel.getByText("会话出错")).toBeVisible();
  await expect(panel.getByText("Fake 会话")).toBeVisible();
});

test("cancels a background permission when its run ends", async ({ page }) => {
  await page.getByRole("button", { name: /Fake 会话/ }).first().click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("background-cancel");
  await page.keyboard.press("Enter");

  await page.getByRole("button", { name: "新建会话", exact: true }).click();

  const bell = page.getByRole("button", { name: /通知/ });
  await expect(bell.getByText("1")).toBeVisible({ timeout: 5000 });

  await bell.click();
  const panel = page.getByRole("dialog", { name: "通知" });
  await expect(panel.getByText("等待审批")).toBeVisible({ timeout: 5000 });
  await expect(panel.getByText("等待审批")).toBeHidden({ timeout: 5000 });
  await expect(panel.getByText("会话已完成")).toBeVisible();
});

test("does not restore a pending permission after reload", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("background");
  await page.keyboard.press("Enter");

  const bell = page.getByRole("button", { name: /通知/ });
  await expect(bell.getByText("1")).toBeVisible();

  await page.reload();

  await expect(page.getByRole("button", { name: /通知/ })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /通知/ }).getByText("1"),
  ).toHaveCount(0);
});
