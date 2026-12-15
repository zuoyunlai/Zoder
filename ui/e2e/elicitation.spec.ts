import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

async function startAsking(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("ask");
  await composer.press("Enter");
  const dialog = page.getByRole("dialog", { name: "需要补充信息" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("answers a form elicitation and sends the content back", async ({
  page,
}) => {
  const dialog = await startAsking(page);

  await dialog.getByLabel("渠道").selectOption("beta");
  await dialog.getByLabel("紧急").check();
  await dialog.getByLabel("b").check();
  await dialog.getByRole("button", { name: "提交" }).click();

  await expect(page.getByText(/收到 accept/)).toBeVisible();
  await expect(page.getByText(/"channel":"beta"/)).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test("declines an elicitation", async ({ page }) => {
  const dialog = await startAsking(page);

  await dialog.getByRole("button", { name: "拒绝" }).click();

  await expect(page.getByText(/收到 decline/)).toBeVisible();
  await expect(dialog).toHaveCount(0);
});
