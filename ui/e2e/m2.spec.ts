import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5Cproj`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("switches provider and refreshes the model options", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();

  const model = page.getByRole("button", { name: "模型", exact: true });
  await expect(model).toHaveAttribute("title", "DeepSeek/fake-1");

  await model.click();
  await page.getByRole("button", { name: /^厂商/ }).click();
  await page.getByRole("button", { name: "GLM", exact: true }).click();

  await expect(model).toHaveAttribute("title", "GLM/glm-4.5");
});
