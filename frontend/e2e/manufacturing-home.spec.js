/**
 * Manufacturing › Home and the stage pages (owner 2026-11-17, the ERPNext flow's stages): the board shows each job in the
 * column of where it stands with its next step; Issue Material lists the jobs waiting for material with Pick List and
 * Start; Production Receipts has its own list, searched; Machine Screen chooses a machine; Leftovers to Return.
 */
import { test, expect } from "./fixtures";

test("a job moves across the board: To submit, then Waiting for material; Issue Material lists its draft, as the Job Sheet list", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto("/admin/manufacturing/home");
  const card = page.getByTestId(`board-job-${job.jobCardNo}`);
  await expect(page.getByTestId("stage-to_submit").getByTestId(`board-job-${job.jobCardNo}`)).toBeVisible({ timeout: 30_000 });
  // Every stage has its column and count
  for (const stage of ["to_submit", "waiting_material", "on_floor", "to_finish", "qc", "to_close"]) await expect(page.getByTestId(`stage-count-${stage}`)).toBeVisible();
  // No buttons on the board (owner 2026-11-17): the card opens its job
  await expect(card.getByRole("button", { name: "Submit" })).toHaveCount(0);
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/jobs/${job.id}$`));

  // Sent for material issue: it waits for its material, its draft on Issue Material
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  await page.goto("/admin/manufacturing/home");
  await expect(page.getByTestId("stage-waiting_material").getByTestId(`board-job-${job.jobCardNo}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("stage-to_submit").getByTestId(`board-job-${job.jobCardNo}`)).toHaveCount(0);
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/jobs/${job.id}$`));

  // Issue Material (as the Job Sheet list): a tab per status, no status dropdown; its draft under All and Draft
  await page.goto("/admin/manufacturing/issue-material");
  const row = page.locator("tbody tr").filter({ has: page.getByTestId(`issue-job-${job.jobCardNo}`) });
  await expect(row).toContainText("Draft", { timeout: 30_000 });
  for (const name of ["All", "Draft", "Issued", "Partly returned", "Returned", "Cancelled"]) await expect(page.getByTestId("issue-tabs").getByRole("button", { name, exact: true })).toBeVisible();
  await page.getByTestId("issue-tabs").getByRole("button", { name: "Returned", exact: true }).click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  await page.getByTestId("issue-tabs").getByRole("button", { name: "Draft", exact: true }).click();
  await expect(row).toBeVisible({ timeout: 30_000 });
  // Search by its number
  const number = (await row.locator("td").first().innerText()).trim() || (await row.innerText()).match(/MI-[\w-]+/)?.[0];
  await page.getByPlaceholder("Search").first().fill("NO-SUCH-ISSUE");
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  await page.getByPlaceholder("Search").first().fill("");
  await expect(row).toBeVisible({ timeout: 30_000 });
  expect(number).toBeTruthy();
  // View opens the issue; Edit opens the draft to change it
  await row.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "View" }).click();
  await expect(page).toHaveURL(/\/admin\/inventory\/material-issue\/[0-9a-f]{24}$/);
  await page.goBack();
  await row.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page).toHaveURL(/\/admin\/inventory\/material-issue\/edit\/[0-9a-f]{24}$/);
});

test("Production Receipts, Machine Screen and Leftovers to Return open and show what is there", async ({ page, seed }) => {
  await seed.seedFloorJob();
  await page.goto("/admin/manufacturing/receipts");
  await expect(page.getByTestId("production-receipts")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("receipts-list")).toBeVisible();
  // The Job Sheet style list: its search goes to the server; nothing has this number
  await page.getByTestId("receipts-list").getByPlaceholder("Search").fill("NO-SUCH-RECEIPT");
  await expect(page.getByTestId("receipts-list").getByText("No records found")).toBeVisible({ timeout: 30_000 });

  // Machine Screen: the press, and its screen
  await page.goto("/admin/manufacturing/machines");
  const press = page.getByTestId("machine-Heidelberg E2E").first();
  await expect(press).toBeVisible({ timeout: 30_000 });
  await press.getByRole("button", { name: "Open screen" }).click();
  await expect(page).toHaveURL(/\/admin\/manufacturing\/machines\/[0-9a-f]{24}$/);

  await page.goto("/admin/manufacturing/leftovers");
  await expect(page.getByTestId("leftover-jobs")).toBeVisible({ timeout: 30_000 });
});
