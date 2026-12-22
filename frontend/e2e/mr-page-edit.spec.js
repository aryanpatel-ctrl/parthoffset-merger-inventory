/**
 * The MR's own page (user decision 2026-10-22): it opens read-only; Edit unlocks the fields with Save / Cancel;
 * Submit for approval; no ⋯ menu. Steps: Fill Form → Submitted for approval.
 */
import { test, expect, pillOf, rowMenu } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("MR page: read-only until Edit; Cancel discards, Save keeps; then Submit for approval locks it", async ({ page, api }) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Edit glue", quantity: 6, unit: "Kg" }],
  });
  const mrId = idOf(mr);
  const remarks = page.getByPlaceholder("Notes or special instructions");

  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Draft");
  // View mode: only Edit (user decision 2026-10-23)
  const button = (name) => page.getByRole("button", { name, exact: true });
  await expect(button("Edit")).toBeVisible();
  await expect(button("Submit for approval")).toHaveCount(0);
  await expect(button("Cancel this MR")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "More" })).toHaveCount(0);
  await expect(remarks).toHaveCount(0);

  // Edit mode: two buttons. Nothing changed: Cancel · Submit for approval; Cancel this MR at the bottom
  await button("Edit").click();
  await expect(button("Cancel")).toBeVisible();
  await expect(button("Submit for approval")).toBeVisible();
  await expect(button("Save")).toHaveCount(0);
  await expect(button("Cancel this MR")).toBeVisible();
  // A change: Cancel · Save (Submit waits until it is saved); Cancel drops it, read-only again
  await remarks.fill("not wanted");
  await expect(button("Save")).toBeVisible();
  await expect(button("Submit for approval")).toHaveCount(0);
  await button("Cancel").click();
  // Something typed and not saved: asked first (Keep editing keeps it, Discard drops it)
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
  await expect(remarks).toHaveCount(0);
  await expect(button("Edit")).toBeVisible();
  expect((await api.get(`/inventory/material-requisition/${mrId}`)).remarks || "").toBe("");

  // Edit → type → Save: saved, still in edit mode, now Submit for approval
  await button("Edit").click();
  await remarks.fill("Deliver to press 2");
  await button("Save").click();
  await expect(button("Submit for approval")).toBeVisible();
  expect((await api.get(`/inventory/material-requisition/${mrId}`)).remarks).toBe("Deliver to press 2");
  // Cancel with nothing unsaved: view mode, the saved remark shown
  await button("Cancel").click();
  await expect(page.getByRole("paragraph").filter({ hasText: /^Deliver to press 2$/ })).toBeVisible();

  // Edit → Submit for approval: locked, no Edit any more
  await button("Edit").click();
  await button("Submit for approval").click();
  await expect(pillOf(page)).toHaveText("Submitted for approval");
  await expect(button("Edit")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "More" })).toHaveCount(0);

  // Submitted: nothing to do by hand on the MR side (Inventory › Review takes it from here)
  await expect(page.getByRole("button", { name: "Cancel this MR" })).toHaveCount(0);
  expect((await api.get(`/inventory/material-requisition/${mrId}`))).toMatchObject({ remarks: "Deliver to press 2", mrStatus: "pending_approval" });
});

test("MR page: a draft can be cancelled from its page (Edit, then Cancel this MR at the bottom)", async ({ page, api }) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Draft cancel glue", quantity: 2, unit: "Kg" }],
  });
  const mrId = idOf(mr);
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Draft");
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Cancel this MR" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("Raised by mistake");
  await dialog.getByRole("button", { name: "Cancel document" }).click();
  await expect(pillOf(page)).toHaveText("Cancelled");
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  expect((await api.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("cancelled");
});

test("A Job Card's demand is the system's: no Edit on its page and Cancel refused; an extra request's draft is cancelled from its page", async ({ page, api, seed }) => {
  const jc = await seed.seedJobCard({ sheets: 800 });
  const demand = (await api.get(`/inventory/material-requisition/by-job-card/${jc.id}`)).find((m) => /^JMD-/.test(m.requisitionNo));
  expect(demand.mrStatus).toBe("approved");
  await page.goto(`/admin/inventory/material-requisition/${demand._id}`);
  await expect(page.getByRole("heading", { name: demand.requisitionNo })).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await expect(api.post(`/inventory/material-requisition/${demand._id}/cancel`, { reason: "Not wanted" })).rejects.toThrow(/is a job's demand/);

  // Extra material for the same job: a draft, cancelled from its own page with a reason
  const extra = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Extra cancel glue", quantity: 2, unit: "Kg" }] });
  await page.goto(`/admin/inventory/material-requisition/${idOf(extra)}`);
  await expect(pillOf(page)).toHaveText("Draft");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Cancel this MR" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("Not needed after all");
  await dialog.getByRole("button", { name: "Cancel document" }).click();
  await expect(pillOf(page)).toHaveText("Cancelled");
  // The demand is untouched
  expect((await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus).toBe("approved");
});

test("MR list: the pencil on a draft opens the MR in edit mode", async ({ page, api }) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Pencil glue", quantity: 4, unit: "Kg" }],
  });
  const number = mr.data?.requisitionNo || mr.requisitionNo;
  // An MR for stock: on the one MR list (owner 2026-11-11), its Draft view
  await page.goto("/admin/inventory/material-requisition");
  const row = page.getByRole("row").filter({ hasText: number });
  // The ⋮ menu's pencil
  await (await rowMenu(page, row)).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/material-requisition/${idOf(mr)}$`));
  // Edit mode (nothing changed yet): Cancel · Submit for approval, fields editable
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit for approval" })).toBeVisible();
  await expect(page.getByPlaceholder("Notes or special instructions")).toBeVisible();
});

test("MR list: one list (owner 2026-11-11); status buttons after the search bar show only that status", async ({ page, api }) => {
  const make = async (name) => api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: name, quantity: 1, unit: "Kg" }],
  });
  const draft = await make("View draft glue");
  const gone = await make("View cancelled glue");
  await api.post(`/inventory/material-requisition/${idOf(gone)}/cancel`, { reason: "not needed any more" });
  const numberOf = (d) => d.data?.requisitionNo || d.requisitionNo;
  const buttons = page.getByRole("group", { name: "MR status" });

  // One list: no second view to choose; an MR for stock is on it
  await page.goto("/admin/inventory/material-requisition");
  await expect(page.getByRole("group", { name: "Which list" })).toHaveCount(0);
  await expect(buttons.getByRole("button")).toHaveText([/^Draft/, /^Submitted for approval/, /^Approved/, /^Fulfilled/, /^Rejected/, /^Closed/, /^Cancelled/]);
  await expect(buttons.getByRole("button", { pressed: true })).toHaveText(/^Draft/);
  await expect(page.getByRole("row").filter({ hasText: numberOf(draft) })).toHaveCount(1);
  await expect(page.getByRole("row").filter({ hasText: numberOf(gone) })).toHaveCount(0);
  // ?view=all: every MR
  await page.goto("/admin/inventory/material-requisition?view=all");
  await expect(buttons.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: numberOf(draft) })).toHaveCount(1);
  await expect(page.getByRole("row").filter({ hasText: numberOf(gone) })).toHaveCount(1);

  await buttons.getByRole("button", { name: /^Draft/ }).click();
  await expect(page).toHaveURL(/view=draft/);
  await expect(buttons.getByRole("button", { name: /^Draft/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("row").filter({ hasText: numberOf(draft) })).toHaveCount(1);
  await expect(page.getByRole("row").filter({ hasText: numberOf(gone) })).toHaveCount(0);

  await buttons.getByRole("button", { name: /^Cancelled/ }).click();
  await expect(page.getByRole("row").filter({ hasText: numberOf(gone) })).toHaveCount(1);
  await expect(page.getByRole("row").filter({ hasText: numberOf(draft) })).toHaveCount(0);
  await expect(page.locator("tbody [data-indicator]").first()).toHaveText("Cancelled");

  // Cancelled again: back to every MR
  await buttons.getByRole("button", { name: /^Cancelled/ }).click();
  await expect(buttons.getByRole("button", { name: /^Cancelled/ })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("row").filter({ hasText: numberOf(draft) })).toHaveCount(1);
});

test("backward through the screens: rejected in Review → fixed on the MR page → resubmitted → Review starts clean", async ({ page, pageAs, api, seed }) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Back glue", quantity: 9, unit: "Kg" }],
  });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);

  // Review: reject it (reason), Submit decision
  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await approver.getByRole("button", { name: "Reject Back glue" }).click();
  await approver.getByRole("textbox", { name: "Reason Back glue" }).fill("order 6 only");
  await approver.getByRole("button", { name: "Submit decision" }).click();
  const dialog = approver.getByRole("alertdialog");
  // No comment box: the dialog only confirms the summary (user decision 2026-10-23)
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Submit" }).click();
  await expect(approver).toHaveURL(/\/admin\/inventory\/review(\?.*)?$/);

  // MR page: Rejected (third step), the reason, Edit + Submit for approval
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Rejected");
  await expect(page.locator("[data-notice]")).toContainText("Rejected");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByPlaceholder("Notes or special instructions").fill("reduced to 6");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Saved: the same button now submits
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(pillOf(page)).toHaveText("Submitted for approval");

  // Review again: nothing chosen (the old rejection does not come back), Submit waits
  await approver.goto(`/admin/inventory/review/${mrId}`);
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(approver.getByRole("button", { name: "Reject Back glue" })).toHaveAttribute("aria-pressed", "false");
  await expect(approver.getByRole("button", { name: "Submit decision" })).toBeDisabled();
});

test("Edit never vanishes: from an earlier step it is still there and goes back to the current step in edit mode", async ({ page, pageAs, api, apiAs, seed }) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Step glue", quantity: 3, unit: "Kg" }],
  });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });

  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  const edit = approver.getByRole("button", { name: "Edit", exact: true });
  await expect(edit).toBeEnabled();
  // An earlier step: no "Viewing … Back to current step" line, and Edit is still there
  await approver.getByRole("button", { name: "View Review" }).click();
  await expect(approver.getByText("Back to current step")).toHaveCount(0);
  await expect(edit).toBeVisible();
  await edit.click();
  // Back on the current step, in edit mode: Send for RFQ on the line, Cancel
  await expect(approver.getByRole("button", { name: "Send Step glue for RFQ" })).toBeVisible();
  await expect(approver.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await approver.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(edit).toBeVisible();

  // MR page on a narrow window: Edit is a plain button, not folded into a ⋯ menu
  const draft = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Narrow glue", quantity: 1, unit: "Kg" }],
  });
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto(`/admin/inventory/material-requisition/${idOf(draft)}`);
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
});

test("partly rejected: MR page step 3 Rejected items → Resubmit (new quantity) → Review decides only that item → step 3", async ({ page, pageAs, api, apiAs, seed }) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [
      { itemType: "other", itemName: "Kept glue", quantity: 5, unit: "Kg" },
      { itemType: "other", itemName: "Back tape", quantity: 40, unit: "Nos" },
      { itemType: "other", itemName: "Dropped wrap", quantity: 3, unit: "Kg" },
    ],
  });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  const saved = await api.get(`/inventory/material-requisition/${mrId}`);
  const lineOf = (name) => String(saved.items.find((l) => l.itemName === name)._id);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/review-lines`, { lines: [
    { lineId: lineOf("Kept glue"), decision: "approved" },
    { lineId: lineOf("Back tape"), decision: "rejected", reason: "too many, ask 20" },
    { lineId: lineOf("Dropped wrap"), decision: "rejected", reason: "not needed" },
  ] });

  // MR page: Partly rejected, third step with the two rejected items and the reasons; view mode only Edit
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Partly rejected");
  await expect(page.getByRole("button", { name: "View Rejected items (2)" })).toHaveAttribute("aria-current", "step");
  const rejected = page.getByRole("table", { name: "Rejected items" });
  await expect(rejected).toContainText("too many, ask 20");
  await expect(rejected).toContainText("not needed");
  await expect(rejected).not.toContainText("Kept glue");
  await expect(page.getByRole("button", { name: "Resubmit Back tape" })).toHaveCount(0);

  // Edit: a choice per item; the button waits for all; Resubmit with 20, accept the other
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const go = page.getByRole("button", { name: /Resubmit for review|Accept rejection$/ }).last();
  await page.getByRole("button", { name: "Resubmit Back tape" }).click();
  await page.getByRole("spinbutton", { name: "Quantity Back tape" }).fill("20");
  await expect(page.getByRole("button", { name: "Resubmit for review" })).toBeDisabled();
  await page.getByRole("button", { name: "Accept rejection Dropped wrap" }).click();
  await page.getByRole("button", { name: "Resubmit for review" }).click();
  await expect(pillOf(page)).toHaveText("Partly approved"); // a resubmitted item waits for the approver (user decision 2026-10-26)
  expect(go).toBeTruthy();
  // The third step stays (traceability): where each item stands and its history
  await expect(page.getByRole("button", { name: "View Rejected items (2)" })).toHaveAttribute("aria-current", "step");
  await expect(rejected.getByRole("row", { name: /Back tape/ })).toContainText("Resubmitted · waiting for approver");
  await expect(rejected.getByRole("row", { name: /Back tape/ })).toContainText("Resubmitted 40 → 20 Pcs");
  await expect(rejected.getByRole("row", { name: /Dropped wrap/ })).toContainText("Rejection accepted");
  await expect(page.locator("[data-notice]")).toContainText("1 resubmitted item is waiting for the approver");
  const after = await api.get(`/inventory/material-requisition/${mrId}`);
  const line = (name) => after.items.find((l) => l.itemName === name);
  expect(line("Back tape")).toMatchObject({ quantity: 20, review: { decision: "pending", previousReason: "too many, ask 20" } });
  expect(line("Dropped wrap").review).toMatchObject({ decision: "rejected", rejectionAccepted: true });

  // Review: back under Pending, but it stays on step 3 (Approved): the approved item stays reachable, the resubmitted
  // one waits under "Waiting for your decision" and is the only one that can be decided
  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  await expect(approver.getByRole("button", { name: "View Approved" })).toHaveAttribute("aria-current", "step");
  await expect(approver.getByText("Waiting for your decision (1)")).toBeVisible();
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(approver.getByRole("button", { name: "Send Kept glue for RFQ" })).toBeVisible();
  // Edit decisions (2026-10-25): the approved item shows its decision as it stands (Approve active)
  await expect(approver.getByRole("button", { name: "Approve Kept glue" })).toHaveAttribute("aria-pressed", "true");
  await expect(approver.getByText("Resubmitted · was rejected: too many, ask 20")).toBeVisible();
  await approver.getByRole("button", { name: "Approve Back tape" }).click();
  await approver.getByRole("button", { name: "Save", exact: true }).click();
  await expect(approver.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  // Step 3: the newly approved item has its own Send for RFQ
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(approver.getByRole("button", { name: "Send Back tape for RFQ" })).toBeVisible();
  expect((await api.get(`/inventory/material-requisition/${mrId}`)).items.find((l) => l.itemName === "Back tape").review.decision).toBe("approved");

  // MR page afterwards: the third step is done (clickable) and keeps the whole story
  await page.reload();
  await page.getByRole("button", { name: "View Rejected items (2)" }).click();
  await expect(rejected.getByRole("row", { name: /Back tape/ })).toContainText("Approved after resubmit");
  await expect(rejected.getByRole("row", { name: /Back tape/ })).toContainText("too many, ask 20");
});
