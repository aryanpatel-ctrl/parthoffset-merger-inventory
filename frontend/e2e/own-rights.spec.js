/**
 * Own rights on screen (user decision 2026-10-25): acting on your own document is decided by role ("Approve own MR",
 * "Review own quotation", "QC own receipt", "Approve own adjustment"), never by a global setting. The pages read the
 * signed-in user's own rights (approval rules) and grey out / leave out the action with a notice naming the right;
 * with the right on the role (or as Super Admin) the action is there and works. The server refuses the same.
 * (The Quotation Review sender is walked in journey/10-quotation-review, the QC receiver in journey/07-qc.)
 */
import { test, expect, pillOf, noticeOf, day, idOf, headBtn, currentStep, sentPo } from "./journey/support";

test.use({ actionTimeout: 15_000 });

const other = (itemName, quantity, unit = "Kg") => ({ itemType: "other", itemName, quantity, unit });
const submittedMr = async (client, itemName) => {
  const mr = await client.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "own rights e2e" }, requestingDepartment: "production",
    requiredDate: day(10), items: [other(itemName, 5)],
  });
  await client.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  return idOf(mr);
};

test("MR: the supervisor's own MR in Review: Edit greyed and the notice names 'Approve own MR'; with the right on his role he decides it; the Super Admin decides his own", async ({ team, page, admin, control }) => {
  test.info().annotations.push({ type: "proves", description: "The requester decides his own MR only with the own right on his role; the page says so and follows the right." });
  const suresh = await team.api("supervisor");
  const mrId = await submittedMr(suresh, "Own rights glue");

  await test.step("Without the own right: Edit greyed with the reason, the notice names the right; the API refuses", async () => {
    const p = await team.page("supervisor");
    await p.goto(`/admin/inventory/review/${mrId}`);
    await expect(currentStep(p)).toHaveAccessibleName("View Review");
    await expect(noticeOf(p)).toHaveText("You raised this MR: only a role with 'Approve own MR' may decide it or change its decisions. Ask another approver, or log in as one.");
    const edit = headBtn(p, "Edit");
    await expect(edit).toBeDisabled();
    await edit.hover({ force: true });
    await expect(p.getByRole("tooltip", { name: "You raised this MR: only a role with 'Approve own MR' may decide it" })).toBeVisible();
    const res = await suresh.try.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approving my own" });
    expect(res.status).toBe(403);
    expect(res.message).toMatch(/only a role with 'Approve own MR' may approve it/);
  });

  await test.step("The own right on his role: Edit works, he approves every item from the page", async () => {
    await control.grant((await team.user("supervisor")).id, ["materialRequisition_approveOwn"]);
    const p = await team.page("supervisor", { fresh: true });
    await p.goto(`/admin/inventory/review/${mrId}`);
    await expect(noticeOf(p)).not.toContainText("You raised this MR");
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: "Approve Own rights glue" }).click();
    await headBtn(p, "Submit decision").click();
    const dialog = p.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Submit" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await suresh.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("approved");
  });

  await test.step("Super Admin: his own MR is his to decide (holds every right)", async () => {
    const own = await submittedMr(admin, "Owner own glue");
    await page.goto(`/admin/inventory/review/${own}`);
    await expect(currentStep(page)).toHaveAccessibleName("View Review");
    await expect(noticeOf(page)).not.toContainText("You raised this MR");
    await expect(headBtn(page, "Edit")).toBeEnabled();
  });
});

test("Stock adjustment: the keeper's own adjustment: no Approve, the notice names 'Approve own adjustment'; someone else's he approves; with the right he approves his own", async ({ team, page, admin, seed, control }) => {
  test.info().annotations.push({ type: "proves", description: "Approving your own stock adjustment needs the own right; the page leaves the action out with the reason and follows the right." });
  await control.setting("adjustment_approval_threshold", 100, "approval");
  const { id: stockId } = await seed.seedStock({ itemName: "Own adjust gum", quantity: 100, rate: 10, unit: "Kg", batchNumber: "OA1" });
  const keeper = await team.api("keeper");
  const pending = async (client, n) => {
    const adj = await client.post("/inventory/adjustments", {
      adjustmentType: "correction", reasonCode: "damaged", reasonDescription: `wet tins ${n}`,
      items: [{ itemType: "other", itemName: "Own adjust gum", inventoryStock: stockId, location: seed.bin.id, batchNumber: "OA1", unit: "Kg", adjustmentQty: -20 }],
    });
    await client.post(`/inventory/adjustments/${idOf(adj)}/submit`);
    return idOf(adj);
  };
  const actionItems = async (p) => {
    await p.getByRole("button", { name: "Actions" }).click();
    const names = await p.getByRole("menuitem").allTextContents();
    await p.keyboard.press("Escape");
    return names.map((n) => n.trim());
  };
  const own = await pending(keeper, 1);

  await test.step("Own adjustment without the own right: Approve not offered, the notice says who may; the API refuses", async () => {
    const p = await team.page("keeper");
    await p.goto(`/admin/inventory/stock-adjustment/${own}`);
    await expect(pillOf(p)).toHaveText(/Pending approval/i);
    await expect(noticeOf(p)).toContainText("You created it: only a role with 'Approve own adjustment' may approve it. Ask another approver, or log in as one.");
    expect(await actionItems(p)).not.toContain("Approve");
    const res = await keeper.try.post(`/inventory/adjustments/${own}/approve`);
    expect(res.status).toBe(403);
    expect(res.message).toMatch(/^You created \S+: only a role with 'Approve own adjustment' may approve it\./);
  });

  await test.step("Someone else's adjustment (the Super Admin's): Approve offered and it approves", async () => {
    const theirs = await pending(admin, 2);
    const p = await team.page("keeper");
    await p.goto(`/admin/inventory/stock-adjustment/${theirs}`);
    await expect(noticeOf(p)).toContainText("Waiting for your approval.");
    await p.getByRole("button", { name: "Actions" }).click();
    await p.getByRole("menuitem", { name: "Approve" }).click();
    await expect(pillOf(p)).toHaveText("Approved");
  });

  await test.step("The own right on his role: Approve offered on his own and it approves", async () => {
    await control.grant((await team.user("keeper")).id, ["stockAdjustment_approveOwn"]);
    const p = await team.page("keeper", { fresh: true });
    await p.goto(`/admin/inventory/stock-adjustment/${own}`);
    await expect(noticeOf(p)).toContainText("Waiting for your approval.");
    await p.getByRole("button", { name: "Actions" }).click();
    await p.getByRole("menuitem", { name: "Approve" }).click();
    await expect(pillOf(p)).toHaveText("Approved");
  });

  await test.step("Super Admin: his own adjustment is offered for approval", async () => {
    const mine = await pending(admin, 3);
    await page.goto(`/admin/inventory/stock-adjustment/${mine}`);
    await expect(noticeOf(page)).toContainText("Waiting for your approval.");
    expect(await actionItems(page)).toContain("Approve");
  });
});

test("QC: the Super Admin receives goods and records their quality check himself (holds 'QC own receipt')", async ({ page, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Super Admin holds every right, the own rights too: the receiver notice never blocks him." });
  const supplier = idOf(await admin.post("/supplier", { supplierName: "Own QC Supplier", itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
  const po = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Own QC tape", quantity: 10, unit: "Kg", rate: 10 }] });
  const grn = await admin.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: seed.bin.id, batchNumber: "OQ1" }] });
  await admin.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
  await page.goto(`/admin/inventory/quality-check/${idOf(grn)}`);
  await expect(noticeOf(page)).not.toContainText("You received");
  await expect(headBtn(page, "Complete QC")).toBeEnabled();
});
