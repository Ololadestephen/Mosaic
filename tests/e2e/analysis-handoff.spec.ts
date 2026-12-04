import { test, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { signInFixture } from "./fixtures";
test("explicit mocked provider: Analyze → persisted strict proposal → review, with no task writes", async ({
  page,
}) => {
  test.skip(
    process.env.MOSAIC_E2E_MOCK_ANALYSIS !== "1",
    "Separate local mocked-provider lane; never live SERV evidence.",
  );
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--conditions=react-server",
    "--import",
    "tsx",
    "tests/e2e/seed-analysis.ts",
  ]);
  const seed = JSON.parse(stdout);
  await signInFixture(page, seed);
  await expect(
    page.getByRole("heading", { name: "A clear view of what’s next." }),
  ).toBeVisible();
  const before = await (
    await page.request.get(`/api/workspaces/${seed.workspaceId}`)
  ).json();
  expect(before.drafts).toHaveLength(0);
  await page.goto(`/app/sources/${seed.sourceId}`);
  const request = page.waitForRequest(
    (r) => r.url().endsWith("/analyze") && r.method() === "POST",
  );
  await page
    .getByRole("button", { name: "Analyze this revision ↗", exact: true })
    .click();
  expect((await request).postDataJSON()).toEqual({
    sourceVersionId: seed.sourceVersionId,
  });
  await expect(
    page.getByRole("heading", { name: "Consider the change." }),
  ).toBeVisible();
  await expect(page.locator("blockquote")).toContainText(
    "SYNTHETIC PROVIDER FIXTURE.",
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Consider the change." }),
  ).toBeVisible();
  const after = await (
    await page.request.get(`/api/workspaces/${seed.workspaceId}`)
  ).json();
  expect(after.tasks).toEqual(before.tasks);
  expect(after.activity).toEqual(before.activity);
  expect(after.drafts).toHaveLength(1);
  expect(after.drafts[0].state).toBe("draft");
  expect(page.url()).toContain(`/app/changes/${after.drafts[0].id}`);
  const attempts = (
    await readFile(".local/evidence/browser-analysis-attempts.jsonl", "utf8")
  )
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x))
    .filter((x) => x.sourceVersionId === seed.sourceVersionId);
  expect(attempts).toEqual([
    { sourceVersionId: seed.sourceVersionId, mocked: true },
  ]);
});

test("mocked graph providers: Analyze → stored proposal with the labelled SERV graph trace", async ({
  page,
}) => {
  test.skip(
    process.env.MOSAIC_E2E_MOCK_GRAPHS !== "1",
    "Separate local mocked-graphs lane; never live SERV evidence.",
  );
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--conditions=react-server",
    "--import",
    "tsx",
    "tests/e2e/seed-analysis.ts",
  ]);
  const seed = JSON.parse(stdout);
  await signInFixture(page, seed);
  await expect(
    page.getByRole("heading", { name: "A clear view of what’s next." }),
  ).toBeVisible();
  // The stored coverage section is gated on the account's coverage allowance;
  // flip only that visibility flag, the stored entries come through for real.
  let storedFingerprint = "";
  await page.route(
    `**/api/workspaces/${seed.workspaceId}/changes/*`,
    async (route) => {
      const request = route.request();
      if (request.url().endsWith("/coverage"))
        return route.fulfill({ json: { fingerprint: storedFingerprint } });
      const response = await route.fetch();
      const body = await response.json();
      storedFingerprint = body.analysis?.graphCoverage?.fingerprint ?? "";
      await route.fulfill({
        response,
        json: { ...body, coverageAvailable: true },
      });
    },
  );
  await page.goto(`/app/sources/${seed.sourceId}`);
  const request = page.waitForRequest(
    (r) => r.url().endsWith("/analyze") && r.method() === "POST",
  );
  await page
    .getByRole("button", { name: "Analyze this revision ↗", exact: true })
    .click();
  expect((await request).postDataJSON()).toEqual({
    sourceVersionId: seed.sourceVersionId,
  });
  await expect(
    page.getByRole("heading", { name: "Consider the change." }),
  ).toBeVisible();

  const trace = page.getByRole("region", { name: "SERV graph trace" });
  await expect(trace).toBeVisible();
  await expect(
    trace.getByRole("heading", { name: "Reconcile graph" }),
  ).toBeVisible();
  await expect(
    trace.getByRole("heading", { name: "Coverage graph" }),
  ).toBeVisible();
  await expect(
    trace.getByText("Graph layout — stored copy, not measured on this run"),
  ).toHaveCount(2);
  await expect(
    trace.getByText("This run — totals from the SERV API"),
  ).toHaveCount(2);
  await expect(trace.getByText("Classify passage")).toHaveCount(2);
  await expect(trace.getByText("Jev decision").first()).toBeVisible();
  const consoleLinks = trace.getByRole("link", {
    name: "Open in SERV console",
  });
  await expect(consoleLinks).toHaveCount(2);
  const href = await consoleLinks.first().getAttribute("href");
  expect(href).toContain("https://console.openserv.ai/graphs?graph=");
  expect(href).toContain("&run=");
  await expect(
    trace.getByText(/Cost: not returned by the SERV API/).first(),
  ).toBeVisible();

  // Stored coverage from the Coverage graph prefills the review, labelled as
  // graph output still needing a human.
  const coverage = page.getByRole("region", { name: "Revision coverage" });
  await expect(coverage).toBeVisible();
  await expect(
    coverage.getByText(
      "Checked by the Coverage graph during analysis — needs human review.",
    ),
  ).toBeVisible();
  await expect(coverage.getByText("2 classified · 0 uncovered")).toBeVisible();

  const attempts = (
    await readFile(".local/evidence/browser-analysis-attempts.jsonl", "utf8")
  )
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x))
    .filter((x) => x.sourceVersionId === seed.sourceVersionId);
  expect(attempts).toEqual([
    {
      sourceVersionId: seed.sourceVersionId,
      mocked: true,
      graph: "gr_069340c11c09c8d5",
    },
    {
      sourceVersionId: seed.sourceVersionId,
      mocked: true,
      graph: "gr_35684395572c8d04",
    },
  ]);
});
