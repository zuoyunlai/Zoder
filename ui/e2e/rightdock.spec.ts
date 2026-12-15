import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(page.getByText("从这里开始")).toBeVisible();
});

test("switches between right dock modes", async ({ page }) => {
  await page.getByRole("button", { name: "文件", exact: true }).click();
  await expect(page.getByText("从这里开始", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Git", exact: true }).click();
  await expect(page.getByLabel("刷新")).toBeVisible();

  await page.getByRole("button", { name: "代码变更", exact: true }).click();
  await expect(page.getByText("本轮还没有代码变更。")).toBeVisible();

  await page.getByRole("button", { name: "从这里开始" }).click();
  await expect(page.getByText("从这里开始")).toBeVisible();
});
