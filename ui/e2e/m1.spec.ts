import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5Cproj`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("shows the workspace name from bootstrap", async ({ page }) => {
  await expect(page.getByText("proj", { exact: true })).toBeVisible();
});

test("renders a tool diff", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByPlaceholder("发送消息，/ 调用指令").fill("你好");
  await page.keyboard.press("Enter");

  await page.getByText("shell").click();

  const messages = page.getByTestId("message-list");
  await expect(messages.getByText("src/a.ts")).toBeVisible();
  await expect(messages.getByText("+b")).toBeVisible();
});
