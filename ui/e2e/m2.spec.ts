import { expect, test } from "@playwright/test";

const bootstrap =
  "/?acp=ws://127.0.0.1:4399/acp&token=test-token&cwd=C%3A%5Cproj";

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("switches provider and refreshes the model options", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话" }).click();

  const provider = page.getByLabel("厂商");
  const model = page.getByLabel("模型");

  await expect(provider).toHaveValue("rustcode-deepseek");
  await expect(model).toHaveValue("fake-1");

  await provider.selectOption("rustcode-glm");

  await expect(provider).toHaveValue("rustcode-glm");
  await expect(model).toHaveValue("glm-4.5");
});
