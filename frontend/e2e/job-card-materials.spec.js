/**
 * The Job Card's "Material for this job" (owner 2026-11-17, in place of the Material Rules): paper and inks are
 * calculated and read only; film, foil, glue, plates and packing are typed here while the card is open (item, quantity in
 * its stock unit, remark), and its demand follows. No stock figures in the box. Every control used: Add material, the
 * item search, quantity, remark, save, change, remove; read only once the job is submitted.
 */
import { test, expect } from "./fixtures";

const said = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const menuItem = (page, words) => page.locator(".chakra-menu__menuitem:visible").filter({ hasText: words });

test("a material is typed on the Job Card, changed and removed; the demand follows, and a submitted job's list is read only", async ({ page, api, seed }) => {
  const t = `${Date.now() % 100000}`;
  const film = `BOPP Film E2E ${t}`;
  await api.post("/inventory/other-items", { itemType: "films", name: film, stockUom: "Kg" });
  const card = await seed.seedJobCard();

  // On Production Planning (owner 2026-11-23: the Job Card page merged into it)
  await page.goto(`/admin/manufacturing/production-planning/edit/${card.id}`);
  const box = page.getByTestId("job-materials");
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Material for this job", { exact: true }).first()).toBeVisible();
  // No stock figures here (they are on the MR)
  for (const heading of ["Issued", "Held For This Job", "Free Stock", "Short"]) await expect(box.getByRole("columnheader", { name: heading })).toHaveCount(0);
  // The paper is calculated, read only
  const paper = box.getByTestId("job-material").first();
  await expect(paper).toContainText("Calculated");
  await expect(paper).toContainText("Sheets");
  await expect(paper.getByTestId("job-material-edit")).toHaveCount(0);

  // Add: search the item, its unit fills in, a quantity and a remark
  await box.getByTestId("job-material-add").click();
  const form = box.getByTestId("job-material-form");
  await form.getByRole("button").first().click();
  await page.getByPlaceholder("Search...").last().fill(film);
  await menuItem(page, film).first().click();
  await expect(form).toContainText("Kg");
  // Nothing typed: said on the screen, nothing saved
  await form.getByTestId("job-material-save").click();
  await said(page, "Type a quantity above 0");
  await form.getByTestId("job-material-quantity").fill("25.5");
  await form.getByTestId("job-material-remark").fill("Front only");
  await form.getByTestId("job-material-save").click();
  await said(page, "Material added");
  const row = box.getByTestId("job-material").filter({ hasText: film });
  await expect(row).toContainText("Entered");
  await expect(row).toContainText("25.5 Kg");
  await expect(row).toContainText("Front only");

  // The job's demand asks it, as typed
  const demandHas = async () => JSON.stringify(await api.get(`/job-card-generate/${card.id}/demand`));
  expect(await demandHas()).toContain(film);
  expect(await demandHas()).toContain("Front only");

  // Changed: the server's refusal is said in its words, then a good quantity is saved
  await row.getByTestId("job-material-edit").click();
  const edit = box.getByTestId("job-material-form");
  await edit.getByTestId("job-material-quantity").fill("1.2345");
  await edit.getByTestId("job-material-save").click();
  await said(page, "1.2345 is not a quantity of Kg (at most 3 decimals)");
  await edit.getByTestId("job-material-quantity").fill("30");
  await edit.getByTestId("job-material-remark").fill("Front, both runs");
  await edit.getByTestId("job-material-save").click();
  await said(page, "Material changed");
  await expect(row).toContainText("30 Kg");
  await expect(row).toContainText("Front, both runs");
  // Still there after a reload
  await page.reload();
  await expect(page.getByTestId("job-materials").getByTestId("job-material").filter({ hasText: film })).toContainText("30 Kg", { timeout: 30_000 });

  // Removed: gone from the box and from the demand
  await page.getByTestId("job-materials").getByTestId("job-material").filter({ hasText: film }).getByTestId("job-material-remove").click();
  await said(page, `${film} is no longer asked for this job`);
  await expect(page.getByTestId("job-materials").getByTestId("job-material").filter({ hasText: film })).toHaveCount(0);
  expect(await demandHas()).not.toContain(film);

  // Submitted to production: the list is read only
  await seed.jobCardStage(card.id, "submitted");
  await page.reload();
  await expect(page.getByTestId("job-materials")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("job-material-add")).toHaveCount(0);
});
