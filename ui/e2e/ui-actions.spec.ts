import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

test.beforeEach(async ({ page }) => {
  await page.goto(bootstrap);
});

test("opens a settings section from the command palette", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await expect(palette).toBeVisible();

  await palette.getByLabel("搜索命令").fill("mcp");
  await palette.getByRole("option").first().click();

  await expect(page.getByText("还没有配置 MCP 服务器。")).toBeVisible();
});

test("lists tools and changes a permission", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await palette.getByLabel("搜索命令").fill("工具权限");
  await palette.getByRole("option").first().click();

  const shell = page.getByLabel("developer__shell 权限");
  await expect(shell).toBeVisible();
  await expect(page.getByLabel("developer__tree 权限")).toHaveValue(
    "always_allow",
  );

  await shell.selectOption("never_allow");
  await expect(shell).toHaveValue("never_allow");
});

test("saves a workflow from settings", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await palette.getByLabel("搜索命令").fill("工作流");
  await palette.getByRole("option").first().click();

  await page.getByLabel("工作流内容").fill(`id: e2e-flow
title: E2E 工作流
steps:
  - id: one
    type: prompt
    text: 执行 E2E
`);
  await page.getByRole("button", { name: "保存工作流" }).click();
  await expect(page.getByLabel("选择工作流")).toHaveValue("e2e-flow");
});

test("shows the context report after a turn", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("你好");
  await composer.press("Enter");
  await expect(page.getByText("你好完成")).toBeVisible();

  await page.getByRole("button", { name: "上下文用量" }).click();
  const panel = page.getByRole("dialog", { name: "上下文构成" });
  await expect(panel.getByText("fake-1")).toBeVisible();
  await expect(panel.getByText("1,200 / 128,000")).toBeVisible();
  await expect(panel.getByText("下一轮将自动压缩")).toBeVisible();
});

test("shows turn and session cost from agent usage", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("你好");
  await composer.press("Enter");
  await expect(page.getByText("你好完成")).toBeVisible();

  const cost = page.getByText("本轮 $0.0042 · 累计 $0.0042");
  await expect(cost).toBeVisible();
  await expect(cost).toHaveAttribute("title", /按 API 价估算/);
});

test("offers compaction near the context limit and preserves the draft", async ({
  page,
}) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("上下文临界");
  await composer.press("Enter");
  await expect(page.getByText("你好完成")).toBeVisible();

  const banner = page.getByRole("alert").filter({ hasText: "上下文已用" });
  await expect(banner).toBeVisible();

  await composer.fill("保留这段草稿");
  await banner.getByRole("button", { name: "压缩上下文" }).click();
  await expect(composer).toHaveValue("保留这段草稿\n/compact ");
});

test("previews a local server from tool output", async ({ page }) => {
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const composer = page.getByPlaceholder("发送消息，/ 调用指令");
  await composer.fill("serve");
  await composer.press("Enter");
  await expect(page.getByText("你好完成")).toBeVisible();

  await page.getByRole("button", { name: "预览" }).first().click();

  await expect(
    page.getByText("预览仅在桌面应用中可用"),
  ).toBeVisible();
});
