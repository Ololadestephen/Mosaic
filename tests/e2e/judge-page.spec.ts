import { expect, test } from "@playwright/test";

test("judge page renders recorded data without sign-in", async ({ page }) => {
  const response = await page.goto("/judge");
  expect(response?.status()).toBe(200);
  expect(page.url()).not.toContain("/login");

  await expect(page.locator(".judge-table tbody tr")).toHaveCount(4);
  await expect(
    page.getByText("proposed no change at all", { exact: false }),
  ).toBeVisible();
  await expect(page.locator(".judge-proposal").first()).toBeVisible();
  await expect(
    page.locator('section[aria-label="SERV graph trace"]'),
  ).toBeVisible();
});

test("landing nav links to the judge page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "For judges" }).click();
  await expect(page).toHaveURL(/\/judge/);
});
