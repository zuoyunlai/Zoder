import { expect, test, type Page } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const bootstrap = `/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`;

/** The localized reason the remote scope shows on the local-only surfaces. */
const REMOTE_UNAVAILABLE = "远程工作区模式下此功能不可用";

/**
 * `bootstrap.ts` carries a scope on the stored-bootstrap branch only: the
 * pairing branch builds a `Bootstrap` without `workspaceScope` and overwrites
 * the stored copy with it. So the remote scope is seeded the way the desktop
 * hands it over — the stored bootstrap gains the field and the page reloads
 * into the stored branch, which reads the payload back as-is.
 */
async function openRemoteScope(page: Page) {
  await page.goto(bootstrap);
  // The pairing branch writes the stored bootstrap while the app connects.
  await page.waitForFunction(
    () => sessionStorage.getItem("zoder.bootstrap") !== null,
  );
  await page.evaluate(() => {
    const raw = sessionStorage.getItem("zoder.bootstrap");
    if (!raw) throw new Error("zoder.bootstrap was not stored");
    const stored = JSON.parse(raw) as Record<string, unknown>;
    sessionStorage.setItem(
      "zoder.bootstrap",
      JSON.stringify({ ...stored, workspaceScope: "remote" }),
    );
  });
  await page.reload();
}

test("local scope keeps the local-only dock entries enabled", async ({
  page,
}) => {
  await page.goto(bootstrap);
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(page.getByText("从这里开始")).toBeVisible();

  // The Git entry keeps its normal hint, stays enabled, and the remote reason
  // is nowhere on the page.
  await expect(page.getByText("分支、变更与提交")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Git/ })).toBeEnabled();
  await expect(page.getByText(REMOTE_UNAVAILABLE)).toHaveCount(0);
});

test("remote scope disables the local-only dock entries and shows the reason", async ({
  page,
}) => {
  await openRemoteScope(page);
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(page.getByText("从这里开始")).toBeVisible();

  // The home entries for the local-only surfaces carry the reason and refuse
  // the click.
  await expect(page.getByText(REMOTE_UNAVAILABLE).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^代码变更/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: /^Git/ })).toBeDisabled();

  // The dock tabs are disabled as well and name the reason in their tooltip.
  await page.getByRole("button", { name: "文件", exact: true }).click();
  const gitTab = page.getByRole("button", { name: "Git", exact: true });
  await expect(gitTab).toBeDisabled();
  await expect(gitTab).toHaveAttribute("title", REMOTE_UNAVAILABLE);
  await expect(
    page.getByRole("button", { name: "浏览器", exact: true }),
  ).toBeDisabled();
});
