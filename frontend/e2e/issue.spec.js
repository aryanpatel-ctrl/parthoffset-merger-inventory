/**
 * Using stock through the screens: a Job Card's material requisition is approved, the stock it needs is reserved
 * for it, the Material Issue form hands 30 of the 40 over, 5 come back on the return screen, and the issue page,
 * the stock list and the ledger agree at every step.
 */
import { test, expect, pillOf, noticeOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("Job Card MR → reserved stock → Material Issue form → return screen → issue page", async ({ page, api, apiAs, seed }) => {
  const notice = noticeOf(page); const pill = pillOf(page);
  await seed.seedStock({ itemName: "Kraft paper", quantity: 60, rate: 10, unit: "Kg", batchNumber: "K1" });
  const jc = await seed.seedJobCard();
  const mr = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr); const mrNumber = mr.data?.requisitionNo || mr.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  const approver = await apiAs(seed.approver.token);
  await approver.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await approver.post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});

  // Not submitted to production yet: the Material Issue form doesn't offer it, and says why
  await page.goto("/admin/inventory/material-issue/new");
  await expect(page.getByTestId("issue-not-submitted")).toContainText("1 more job has an approved MR", { timeout: 30000 });
  await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: jc.jobCardNo })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await seed.jobCardStage(jc.id, "submitted"); // Material goes to a job submitted to production (F3)
  // The MR page: approved, and its stock is reserved (40 of the 60; 20 free)
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(page.getByRole("heading", { name: mrNumber })).toBeVisible();
  // The MR page shows the outcome to the requester (user decision 2026-10-26; approval itself lives in Inventory › Review)
  await expect(pill).toHaveText("Stock Complete"); // all 40 held: the requester sees it is ready
  expect(await api.stock("Kraft paper")).toMatchObject({ quantity: 60, reservedQty: 40, availableQty: 20 });

  // The Material Issue form: job card → its MR → who gets it → quantity
  await page.goto("/admin/inventory/material-issue/new");
  await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
  await page.getByRole("menuitem", { name: jc.jobCardNo }).click();
  // The job has its Job Material Demand too: the extra request is picked
  await page.getByRole("button", { name: "Select MR" }).click();
  await page.getByRole("menuitem", { name: mrNumber }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  const row = page.getByRole("row", { name: /Kraft paper/ });
  await expect(row).toContainText("40");                       // requested
  // From: the item has no issue location, so the oldest lot first; the store may pick a place that has it
  const from = row.getByRole("combobox", { name: "Issue Kraft paper from" });
  await expect(from).toHaveValue("");
  await expect(from.locator("option").first()).toHaveText("Oldest lot first (any place)");
  await expect(from.locator("option", { hasText: "Main Store: 60 Kg" })).toHaveCount(1);
  await from.selectOption({ label: "Main Store: 60 Kg" });
  // More than requested is refused on the form: the value stays as typed, the line says what was asked for,
  // and Confirm is held until it is corrected
  const qty = row.getByRole("spinbutton");
  await qty.fill("45");
  await qty.press("Tab");
  await expect(qty).toHaveValue("45");
  await expect(row.getByRole("alert")).toContainText("Only 40 Kg requested");
  await expect(page.getByRole("button", { name: "Confirm Issue" })).toBeDisabled();
  await qty.fill("30");
  await qty.press("Tab");
  await expect(row.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Confirm Issue" }).click();

  // The issue page: issued, 30 out, the stock row shows it
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/);
  const issueId = page.url().split("/").pop();
  await expect(pill).toHaveText("Issued");
  await expect(notice).toContainText(/Issued/);
  await expect(page.getByRole("row", { name: /Kraft paper/ })).toContainText("30 Kg");
  await expect(page.getByRole("row", { name: /Kraft paper/ })).toContainText("Main Store");
  expect(await api.stock("Kraft paper")).toMatchObject({ quantity: 30, reservedQty: 10, availableQty: 20 });
  expect((await api.get(`/inventory/material-issue/${issueId}`)).issueStatus).toBe("issued");

  // 5 come back usable: the return screen, then the issue page shows the return and the stock the 35
  await page.getByRole("button", { name: "Record return…" }).click();
  await expect(page).toHaveURL(new RegExp(`/material-issue/return/${issueId}`));
  await page.getByRole("row", { name: /Kraft paper/ }).getByRole("spinbutton").fill("5");
  await page.getByRole("textbox", { name: "Return Reason" }).fill("left over after the run");
  await page.getByRole("button", { name: "Record Return" }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/material-issue/${issueId}$`));
  await expect(pill).toHaveText("Partly returned");
  await expect(page.getByRole("cell", { name: /left over after the run/i })).toBeVisible();
  await expect(page.getByText("Back to stock (usable)").first()).toBeVisible();
  expect(await api.stock("Kraft paper")).toMatchObject({ quantity: 35, reservedQty: 15, availableQty: 20 });
  const issue = await api.get(`/inventory/material-issue/${issueId}`);
  expect(issue.items[0]).toMatchObject({ issuedQty: 30, returnedQty: 5 });
  expect(issue.returns[0]).toMatchObject({ returnedQty: 5, returnTo: "stock" });

  // Once something came back the issue cannot be cancelled: the page does not offer it
  const actions = page.getByRole("button", { name: "Actions" });
  if (await actions.count()) {
    await actions.click();
    await expect(page.getByRole("menuitem", { name: "Cancel…" })).toHaveCount(0);
    await page.keyboard.press("Escape");
  }

  await page.goto("/admin/manufacturing/tracking");
  await expect(page.getByRole("row", { name: /Kraft paper.*35 Kg/ })).toBeVisible();
  const rec = await api.reconcile();
  expect(rec.mismatches || rec.data?.mismatches || []).toEqual([]);
});

test("A draft issue is cancelled with no reason, as its dialog says", async ({ page, api, apiAs, seed }) => {
  await seed.seedStock({ itemName: "Draft paper", quantity: 60, rate: 10, unit: "Kg", batchNumber: "D1" });
  const jc = await seed.seedJobCard();
  const mr = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Draft paper", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await seed.jobCardStage(jc.id, "submitted");
  const me = await api.get("/auth/me").catch(() => null);
  const slip = await api.post("/inventory/material-issue", { materialRequisition: mrId, issuedTo: me?.data?._id || me?._id || seed.approver.id, items: [{ mrItemIndex: 0, issuedQty: 10, unit: "Kg" }], saveAsDraft: true });
  await page.goto(`/admin/inventory/material-issue/${idOf(slip)}`);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel…" }).click();
  await page.getByRole("button", { name: "Cancel document" }).click();
  await expect(pillOf(page)).toHaveText("Cancelled");
});

test("An MR reads Stock Complete once all it needs is held in stock, and Approved again when the stock goes", async ({ page, api, apiAs, seed }) => {
  await seed.seedStock({ itemName: "Ready paper", quantity: 30, rate: 10, unit: "Kg", batchNumber: "RP1" });
  const jc = await seed.seedJobCard();
  const mr = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Ready paper", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });

  // 30 of the 40 held: approved, not ready
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Approved", { timeout: 30000 });

  // The last 10 come in
  await seed.seedStock({ itemName: "Ready paper", quantity: 10, rate: 10, unit: "Kg", batchNumber: "RP2" });
  await page.reload();
  await expect(pillOf(page)).toHaveText("Stock Complete", { timeout: 30000 });
});

test("The over-issue allowance (System Settings › Stock): at 10% the form lets a line go 10% over what is asked, says so, and refuses more", async ({ page, api, apiAs, seed }) => {
  await seed.seedStock({ itemName: "Kraft paper", quantity: 60, rate: 10, unit: "Kg", batchNumber: "K1" });
  const jc = await seed.seedJobCard();
  const mr = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr); const mrNumber = mr.data?.requisitionNo || mr.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await seed.jobCardStage(jc.id, "submitted");
  await api.put("/inventory/system-settings/stock.over_issue_percent", { value: 10 });
  try {
    await page.goto("/admin/inventory/material-issue/new");
    await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
    await page.getByRole("menuitem", { name: jc.jobCardNo }).click();
    await page.getByRole("button", { name: "Select MR" }).click();
    await page.getByRole("menuitem", { name: mrNumber }).click();
    await page.getByRole("button", { name: "Select Person" }).click();
    await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
    const row = page.getByRole("row", { name: /Kraft paper/ });
    const qty = row.getByRole("spinbutton");
    // 44 of 40: allowed, and said
    await qty.fill("44");
    await qty.press("Tab");
    await expect(row.getByTestId(/^issue-over-/)).toHaveText("4 Kg over what is asked (allowed)");
    await expect(row.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Confirm Issue" })).toBeEnabled();
    // 45: more than the allowance
    await qty.fill("45");
    await qty.press("Tab");
    await expect(row.getByRole("alert")).toContainText("Only 40 Kg requested on this line (44 with the allowance)");
    await expect(page.getByRole("button", { name: "Confirm Issue" })).toBeDisabled();
    await qty.fill("44");
    await qty.press("Tab");
    await page.getByRole("button", { name: "Confirm Issue" }).click();
    await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/);
    expect(await api.stock("Kraft paper")).toMatchObject({ quantity: 16 });
  } finally {
    await api.put("/inventory/system-settings/stock.over_issue_percent", { value: 0 });
  }
});
