import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("forks a chat from a user message and switches back", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("hello");
  await composer.press("Enter");

  await expect(page.getByText("你好完成")).toBeVisible();

  const userBubble = page.locator("[data-item-id]", { hasText: "hello" });
  await userBubble.getByRole("button", { name: "分支" }).click();

  const chip = page.getByRole("button", { name: /分支自/ });
  await expect(chip).toBeVisible();
  await expect(
    page.locator("[data-item-id]", { hasText: "hello" }),
  ).toBeVisible();
  await expect(page.getByText("你好完成")).toHaveCount(0);

  await chip.click();
  await page.getByRole("menuitem", { name: "hello", exact: true }).click();

  await expect(page.getByText("你好完成")).toBeVisible();
  await expect(page.getByRole("button", { name: /分支自/ })).toHaveCount(0);
});
