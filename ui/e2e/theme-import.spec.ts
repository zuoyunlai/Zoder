import { expect, test } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

async function openThemeSettings(page: import("@playwright/test").Page) {
  await page.goto(bootstrap);
  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", ctrlKey: true }),
    );
  });
  await page.getByRole("button", { name: "主题", exact: true }).click();
}

test("applies a full Ztheme registry JSON", async ({ page }) => {
  await openThemeSettings(page);

  await page.getByLabel("主题 JSON").fill(
    JSON.stringify({
      name: "Registry",
      type: "registry:style",
      css: { "@layer base": { body: { "letter-spacing": "0em" } } },
      cssVars: {
        theme: { "font-sans": "Inter, system-ui, sans-serif" },
        light: {
          background: "oklch(1 0 0)",
          primary: "oklch(0.6 0.1 200)",
          "chart-1": "oklch(0.5 0.1 1)",
        },
      },
    }),
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "应用主题", exact: true })
    .click();

  await expect(page.getByText("已应用：Registry")).toBeVisible();
  await expect(page.getByText("已忽略 1 个不支持的变量")).toBeVisible();
  expect(
    await page.evaluate(() =>
      document.documentElement.style.getPropertyValue("--background"),
    ),
  ).toBe("oklch(1 0 0)");
  expect(
    await page.evaluate(() =>
      document.documentElement.style.getPropertyValue("--font-sans"),
    ),
  ).toBe("Inter, system-ui, sans-serif");
});

test("imports a theme from a Ztheme link", async ({ page }) => {
  await page.route("http://localhost:3001/r/themes/ocean", (route) =>
    route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify({
        name: "Linked",
        cssVars: { light: { primary: "oklch(0.5 0.1 200)" } },
      }),
    }),
  );

  await openThemeSettings(page);
  await page
    .getByLabel("主题 JSON")
    .fill("http://localhost:3001/editor/theme/ocean");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "应用主题", exact: true })
    .click();

  await expect(page.getByText("已应用：Linked")).toBeVisible();
  expect(
    await page.evaluate(() =>
      document.documentElement.style.getPropertyValue("--primary"),
    ),
  ).toBe("oklch(0.5 0.1 200)");
});
