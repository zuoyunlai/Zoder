import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("streams a reply and renders a tool card", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("你好");
  await page.keyboard.press("Enter");

  await expect(page.getByText("你好完成")).toBeVisible();
  await expect(page.getByText("shell")).toBeVisible();
  await expect(page.getByText("已完成")).toBeVisible();
});

test("restores a session through session/load", async ({ page }) => {
  await page.getByRole("button", { name: /^Fake 会话/ }).click();

  await expect(page.getByText("历史问题")).toBeVisible();
  await expect(page.getByText("历史回答")).toBeVisible();
});

test("asks for permission before continuing a dangerous turn", async ({
  page,
}) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("danger");
  await page.keyboard.press("Enter");

  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("需要审批")).toBeVisible();
  await page.getByRole("button", { name: "允许一次" }).click();

  await expect(page.getByText("你好完成")).toBeVisible();
});

test("applies imported Ztheme variables", async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", ctrlKey: true }),
    );
  });
  await page.getByRole("button", { name: "主题", exact: true }).click();
  await page.getByLabel("主题 JSON").fill(
    JSON.stringify({
      name: "E2E",
      cssVars: { light: { "--primary": "oklch(0.5 0.1 200)" } },
    }),
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "应用主题", exact: true })
    .click();

  const value = await page.evaluate(() =>
    document.documentElement.style.getPropertyValue("--primary"),
  );
  expect(value).toBe("oklch(0.5 0.1 200)");
});
