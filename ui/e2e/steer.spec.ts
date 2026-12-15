import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5Cproj`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
});

test("drops attachments when starting another chat", async ({ page }) => {
  await page.getByTestId("composer-file-input").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hello"),
  });
  await expect(page.getByText("notes.txt", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "新建会话", exact: true }).click();

  await expect(page.getByText("notes.txt", { exact: true })).toHaveCount(0);
});

test("queues a message during a turn and drops it on stop", async ({ page }) => {
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("hold");
  await composer.press("Enter");

  const streamingComposer = page.getByPlaceholder(
    "输入消息，本轮结束后发送",
  );
  await expect(streamingComposer).toBeVisible();

  await streamingComposer.fill("queued message");
  await streamingComposer.press("Enter");

  await expect(page.getByTestId("composer-queued")).toContainText(
    "已排队 1 条",
  );
  await expect(page.getByRole("status")).toContainText("已加入队列");

  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.getByTestId("composer-queued")).toHaveCount(0);
});

test("steers the active run instead of starting a second prompt", async ({
  page,
}) => {
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("hold");
  await composer.press("Enter");

  const streamingComposer = page.getByPlaceholder(
    "输入消息，本轮结束后发送",
  );
  await expect(streamingComposer).toBeVisible();

  await streamingComposer.fill("insert this");
  await page.getByTestId("composer-steer").click();

  await expect(page.getByText("insert this", { exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toContainText(
    "已插话，将在下一步生效",
  );
});
