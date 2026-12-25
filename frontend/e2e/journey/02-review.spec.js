/**
 * Inventory › Review, as the approvers work it (Asha and Arun, approvers; Ravi, the requester; Bharat, the buyer):
 * a decision per line (approve, approve less, hold, reject with their reasons), held items released later, a
 * rejected item resubmitted by the requester, the buyer sending an item back, Send for RFQ taken back, two
 * approvers on the same MR at once, an item the stock covers, and the "at review" / "now" figures.
 */
import {
  test, expect, pillOf, noticeOf, day, idOf, rowsOf, headBtn, headButtons, currentStep, toast, expectActivity,
  formatDateTime,
} from "./support";

test.use({ actionTimeout: 15_000 });

const other = (itemName, quantity, unit = "Kg") => ({ itemType: "other", itemName, quantity, unit });
/**
 * An extra material request on a Job Card (other items), raised and submitted by the requester: Review decides it line by
 * line. What stock can't cover is sent for RFQ from it once approved, as any MR's (owner 2026-11-11: Material Planning gone)
 */
const submittedJobCardMr = async (requester, jobCard, items) => {
  const mr = await requester.post("/inventory/material-requisition", { origin: "job_card", jobCard, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items });
  await requester.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  const full = await requester.get(`/inventory/material-requisition/${idOf(mr)}`);
  return { mrId: idOf(mr), mrNo: full.requisitionNo, lineOf: (name) => String(full.items.find((l) => l.itemName === name)._id) };
};
const itemsRow = (page, name) => page.locator("#mr-items").getByRole("row", { name: new RegExp(name) });
const heldRow = (page, name) => page.locator("#mr-held").getByRole("row", { name: new RegExp(name) });

// needs the rebuilt production step (2026-12-24): a job's MR nets stock, an MR for stock does not
test.skip("Per line: approve, approve less (reason), hold, reject (reason) → one decision; figures 'now' before, 'at review' after", async ({ team, seed }) => {
  test.info().annotations.push(
    { type: "proves", description: "Each line gets its own decision; a cut or a rejection cannot be saved without its reason; the saved decision, the figures and the activity agree with the database." },
    { type: "proves", description: "Undecided lines show the stock 'now'; decided lines show the figures 'at review' with the decision's time." },
  );
  const jc = await seed.seedJobCard();
  await seed.seedStock({ itemName: "Review glue", quantity: 30, rate: 120, unit: "Kg", batchNumber: "RG1" });
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const asha = await team.user("approver");
  const { mrId, mrNo } = await submittedJobCardMr(raviApi, jc.id, [other("Review glue", 100), other("Review tape", 50, "Nos"), other("Review thread", 10), other("Review foil", 5)]);
  const page = await team.page("approver");

  await test.step("Review opens in view mode on step 2: Available 30 for the glue, said to be 'now'; what stock lacks is to RFQ", async () => {
    await page.goto(`/admin/inventory/review/${mrId}`);
    await expect(currentStep(page)).toHaveAccessibleName("View Review");
    expect(await headButtons(page)).toEqual(["Edit"]);
    await expect(itemsRow(page, "Review glue")).toContainText(/30\s*now/);
    const plan = await ashaApi.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items.map((p) => [p.itemName, p.availableStock, p.toRfq])).toEqual([["Review glue", 30, 70], ["Review tape", 0, 50], ["Review thread", 0, 10], ["Review foil", 0, 5]]);
  });

  await test.step("Edit: Submit decision is greyed out until every line has a decision; nothing is chosen beforehand", async () => {
    await headBtn(page, "Edit").click();
    expect(await headButtons(page)).toEqual(["Cancel", "Submit decision (disabled)"]);
    for (const n of ["Review glue", "Review tape", "Review thread", "Review foil"]) {
      await expect(page.getByRole("button", { name: `Approve ${n}` })).toHaveAttribute("aria-pressed", "false");
    }
  });

  await test.step("Approve glue, approve 30 of 50 tape, hold thread, reject foil: reasons are asked before the dialog opens", async () => {
    await page.getByRole("button", { name: "Approve Review glue" }).click();
    await page.getByRole("button", { name: "Approve Review tape" }).click();
    await page.getByRole("spinbutton", { name: "Approved quantity Review tape" }).fill("30");
    await page.getByRole("button", { name: "Hold Review thread" }).click();
    await page.getByRole("button", { name: "Reject Review foil" }).click();
    await headBtn(page, "Submit decision").click();
    await expect(page.getByText("Give the reason for approving less", { exact: true })).toBeVisible();
    await expect(page.getByText("Give the reason for rejecting it", { exact: true })).toBeVisible();
    // Said under the lines only: no toast as well
    await expect(toast(page, "Check the decisions")).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect((await ashaApi.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("pending_approval");
    await page.getByRole("textbox", { name: "Reason Review tape" }).fill("thirty covers this job");
    await page.getByRole("textbox", { name: "Reason Review foil" }).fill("foil is not on this job card");
  });

  let decidedAt;
  await test.step("Submit decision: '2 approved (1 for less), 1 on hold, 1 rejected' → saved line by line", async () => {
    await headBtn(page, "Submit decision").click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByTestId("decision-summary")).toHaveText("2 approved (1 for less), 1 on hold, 1 rejected");
    await dialog.getByRole("button", { name: "Submit" }).click();
    await expect(dialog).toBeHidden();
    await expect(currentStep(page)).toHaveAccessibleName("View Approved");
    const mr = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    const line = (n) => mr.items.find((l) => l.itemName === n);
    expect(mr.mrStatus).toBe("approved");
    expect(line("Review glue").review).toMatchObject({ decision: "approved" });
    expect(line("Review tape").review).toMatchObject({ decision: "approved", approvedQty: 30, reason: "thirty covers this job" });
    expect(line("Review thread").review).toMatchObject({ decision: "hold" });
    expect(line("Review foil").review).toMatchObject({ decision: "rejected", reason: "foil is not on this job card" });
    expect(line("Review glue").stockAtReview).toMatchObject({ available: 30, toRfq: 70 });
    decidedAt = line("Review glue").stockAtReview.at;
    const plan = await ashaApi.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items.map((p) => [p.itemName, p.toBuy])).toEqual([["Review glue", 70], ["Review tape", 30], ["Review thread", 0], ["Review foil", 0]]);
    await expectActivity(ashaApi, "mr", mrId, { name: asha.name, text: /pproved/ });
  });

  await test.step("Step 3: the two approved items (30 of 50 asked), 'at review <time>'; the held one waits below", async () => {
    await expect(page.getByText("Approved items (2)")).toBeVisible();
    await expect(itemsRow(page, "Review tape")).toContainText("30 Pcs");
    await expect(itemsRow(page, "Review tape")).toContainText("of 50 Pcs asked");
    await expect(itemsRow(page, "Review glue")).toContainText(`at review · ${formatDateTime(decidedAt)}`);
    await expect(itemsRow(page, "Review foil")).toHaveCount(0);
    await expect(page.getByText("Waiting for your decision (1)")).toBeVisible();
    await expect(heldRow(page, "Review thread")).toContainText("On hold");
    await expect(noticeOf(page)).toContainText("1 item is on hold.");
  });

  await test.step("The requester's MR page: Partly rejected, the rejected item and its reason", async () => {
    const mrPage = await team.page("requester");
    await mrPage.goto(`/admin/inventory/material-requisition/${mrId}`);
    await expect(mrPage.getByRole("heading", { name: mrNo })).toBeVisible();
    await expect(pillOf(mrPage)).toHaveText("Partly rejected");
    await expect(noticeOf(mrPage)).toContainText("1 item was rejected by the approver. Click Edit, then Resubmit");
    await expect(mrPage.getByRole("table", { name: "Rejected items" })).toContainText("foil is not on this job card");
  });

  await test.step("Point in time: stock rises to 130 Kg; the decided glue still shows 30 'at review'", async () => {
    await seed.seedStock({ itemName: "Review glue", quantity: 100, rate: 125, unit: "Kg", batchNumber: "RG2" });
    await page.reload();
    await expect(itemsRow(page, "Review glue")).toContainText(`at review · ${formatDateTime(decidedAt)}`);
    await expect(itemsRow(page, "Review glue")).toContainText(/30/);
    await expect(itemsRow(page, "Review glue")).not.toContainText(/130/);
    // A hold is a decision too: the held thread keeps its figures from the review
    await expect(heldRow(page, "Review thread")).toContainText(`at review · ${formatDateTime(decidedAt)}`);
    await expect(heldRow(page, "Review thread")).not.toContainText("now");
  });
});

test("Held item released later; rejected item resubmitted by the requester with a new quantity; decided again", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "A hold and a rejection are not dead ends: the approver releases the hold, the requester resubmits the rejected line, and only those lines are decided again." });
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const mr = await raviApi.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "bulk_discount", text: "season build" }, requestingDepartment: "production", requiredDate: day(10),
    items: [other("Kept screen", 500, "Nos"), other("Held screw", 1000, "Nos"), other("Cut socket", 200, "Nos")],
  });
  const mrId = idOf(mr);
  await raviApi.post(`/inventory/material-requisition/${mrId}/submit`);
  const saved = await raviApi.get(`/inventory/material-requisition/${mrId}`);
  const lineOf = (n) => String(saved.items.find((l) => l.itemName === n)._id);
  await ashaApi.post(`/inventory/material-requisition/${mrId}/review-lines`, { lines: [
    { lineId: lineOf("Kept screen"), decision: "approved" },
    { lineId: lineOf("Held screw"), decision: "hold" },
    { lineId: lineOf("Cut socket"), decision: "rejected", reason: "too many, ask 120" },
  ] });

  const requester = await team.page("requester");
  await test.step("Ravi: MR page step 'Rejected items' → Edit → Resubmit 120 → Resubmit for review", async () => {
    await requester.goto(`/admin/inventory/material-requisition/${mrId}`);
    await expect(pillOf(requester)).toHaveText("Partly rejected");
    await headBtn(requester, "Edit").click();
    await requester.getByRole("button", { name: "Resubmit Cut socket" }).click();
    await requester.getByRole("spinbutton", { name: "Quantity Cut socket" }).fill("120");
    await headBtn(requester, "Resubmit for review").click();
    // The MR page's words (user decision 2026-10-26): approved, an item waiting for the approver again
    await expect(pillOf(requester)).toHaveText("Partly approved");
    await expect(noticeOf(requester)).toContainText("1 resubmitted item is waiting for the approver.");
    const after = await raviApi.get(`/inventory/material-requisition/${mrId}`);
    expect(after.items.find((l) => l.itemName === "Cut socket")).toMatchObject({ quantity: 120, review: { decision: "pending", previousReason: "too many, ask 120" } });
  });

  const page = await team.page("approver");
  await test.step("Asha: step 3, 'Waiting for your decision (2)' — the held screw and the resubmitted socket; the approved screen shows Approve active (Edit decisions)", async () => {
    await page.goto(`/admin/inventory/review/${mrId}`);
    await expect(currentStep(page)).toHaveAccessibleName("View Approved");
    await expect(page.getByText("Waiting for your decision (2)")).toBeVisible();
    await expect(noticeOf(page)).toContainText("1 rejected item was changed and sent back by the requester. 1 item is on hold.");
    await headBtn(page, "Edit").click();
    await expect(page.getByRole("button", { name: "Approve Kept screen" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Hold Held screw" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Resubmitted · was rejected: too many, ask 120")).toBeVisible();
    // Nothing changed yet: Save greyed out
    await expect(headBtn(page, "Save")).toBeDisabled();
  });
  await test.step("Approve the socket (120) and release the screw (approve) → Save → both can be sent for RFQ", async () => {
    await page.getByRole("button", { name: "Approve Cut socket" }).click();
    await page.getByRole("button", { name: "Approve Held screw" }).click();
    await headBtn(page, "Save").click();
    await expect(toast(page, "2 decisions changed")).toBeVisible();
    const mr2 = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr2.items.map((l) => [l.itemName, l.review.decision])).toEqual([["Kept screen", "approved"], ["Held screw", "approved"], ["Cut socket", "approved"]]);
    const plan = await ashaApi.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items.map((p) => [p.itemName, p.toBuy])).toEqual([["Kept screen", 500], ["Held screw", 1000], ["Cut socket", 120]]);
    await expect(page.getByText(/Waiting for your decision/)).toHaveCount(0);
    await headBtn(page, "Edit").click();
    for (const n of ["Kept screen", "Held screw", "Cut socket"]) await expect(page.getByRole("button", { name: `Send ${n} for RFQ` })).toBeVisible();
  });
});

test("Buyer sends an item back (reason required); Review decides it again; Send for RFQ taken back only while no RFQ uses it", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "The buyer can question an approved quantity only with a reason; the approver sees it; a sent line can be taken back until an RFQ holds it, then the refusal names the RFQ." });
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const bharatApi = await team.api("buyer");
  const sup = idOf(await admin.post("/supplier", { supplierName: "Undo Traders", itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
  const mr = await raviApi.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10),
    items: [other("Back glue", 40), other("Back tape", 20, "Nos")],
  });
  const mrId = idOf(mr); const mrNo = (await raviApi.get(`/inventory/material-requisition/${mrId}`)).requisitionNo;
  await raviApi.post(`/inventory/material-requisition/${mrId}/submit`);
  await ashaApi.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await ashaApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`);

  const buyer = await team.page("buyer");
  await test.step("Bharat: Waiting to buy → Send back with no reason is refused; with a reason the MR leaves the list", async () => {
    await buyer.goto("/admin/inventory/vendor-rfq?view=waiting");
    const row = buyer.getByRole("row").filter({ hasText: mrNo });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await buyer.locator(".chakra-popover__content:visible").getByRole("button", { name: "Send back" }).click();
    const dialog = buyer.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Send back" }).click();
    await expect(dialog).toContainText("A reason is required");
    await dialog.getByRole("textbox").fill("rates went up, please confirm the glue quantity");
    await dialog.getByRole("button", { name: "Send back" }).click();
    await expect(dialog).toBeHidden();
    await expect(buyer.getByRole("row").filter({ hasText: mrNo })).toHaveCount(0);
    const res = await bharatApi.try.post(`/inventory/material-requisition/${mrId}/send-back`, { lineIds: [] });
    expect(res.status).toBe(400);
  });

  const page = await team.page("approver");
  await test.step("Asha: 'Sent back by buyer' with the reason; approves 30 Kg glue and sends both again", async () => {
    await page.goto(`/admin/inventory/review/${mrId}`);
    await expect(noticeOf(page)).toContainText("sent back by the buyer");
    await expect(page.locator("#mr-held")).toContainText("Sent back by buyer");
    await expect(page.locator("#mr-held")).toContainText("rates went up, please confirm the glue quantity");
    await headBtn(page, "Edit").click();
    await page.getByRole("button", { name: "Approve Back glue" }).click();
    await page.getByRole("spinbutton", { name: "Approved quantity Back glue" }).fill("30");
    await page.getByRole("textbox", { name: "Reason Back glue" }).fill("thirty at the new rate");
    await page.getByRole("button", { name: "Approve Back tape" }).click();
    await headBtn(page, "Save").click();
    await expect(toast(page, "2 decisions changed")).toBeVisible();
    await headBtn(page, "Edit").click();
    await page.getByRole("button", { name: "Send Back glue for RFQ" }).click();
    await expect(page.getByRole("button", { name: "Send Back glue for RFQ" })).toHaveCount(0);
    await page.getByRole("button", { name: "Send Back tape for RFQ" }).click();
    await expect(page.getByRole("button", { name: "Send Back tape for RFQ" })).toHaveCount(0);
    const plan = await ashaApi.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items.map((p) => [p.itemName, p.toBuy])).toEqual([["Back glue", 30], ["Back tape", 20]]);
  });

  await test.step("Undo send on the tape (no RFQ yet): back to 'Not sent', off the RFQ list", async () => {
    await page.getByRole("button", { name: "Undo send Back tape" }).click();
    // In edit mode a line not sent shows its Send button again (view mode says "Not sent")
    await expect(page.getByRole("button", { name: "Send Back tape for RFQ" })).toBeVisible();
    await headBtn(page, "Cancel").click();
    await expect(itemsRow(page, "Back tape")).toContainText("Not sent");
    await headBtn(page, "Edit").click();
    const mr2 = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr2.items.find((l) => l.itemName === "Back tape").rfqSendPending).toBe(true);
  });

  await test.step("Once the glue is in an RFQ, Undo send is gone and the API refuses naming the RFQ", async () => {
    const rfq = await bharatApi.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: sup }], items: [{ itemType: "other", itemName: "Back glue", quantity: 30, unit: "Kg", mrItemIndex: 0 }] });
    await page.reload();
    await headBtn(page, "Edit").click();
    await expect(page.getByRole("button", { name: "Undo send Back glue" })).toHaveCount(0);
    const mr2 = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    const res = await ashaApi.try.post(`/inventory/material-requisition/${mrId}/undo-send`, { lineIds: [String(mr2.items[0]._id)] });
    expect(res.status).toBe(400);
    expect(res.message).toBe(`"Back glue" is in ${rfq.rfqNumber}. Cancel that first.`);
  });
});

test("Two approvers on the same MR at once: the second is refused 'just approved by …, reload' and the page shows the first decision", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "Two people deciding at the same time never overwrite each other; the late one gets a clear message and a refreshed page." });
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const asha = await team.user("approver");
  const mr = await raviApi.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10),
    items: [other("Race glue", 12)],
  });
  const mrId = idOf(mr);
  await raviApi.post(`/inventory/material-requisition/${mrId}/submit`);
  const a = await team.page("approver");
  const b = await team.page("approver2");
  for (const p of [a, b]) {
    await p.goto(`/admin/inventory/review/${mrId}`);
    await headBtn(p, "Edit").click();
  }
  await test.step("Asha approves", async () => {
    await a.getByRole("button", { name: "Approve Race glue" }).click();
    await headBtn(a, "Submit decision").click();
    await a.getByRole("alertdialog").getByRole("button", { name: "Submit" }).click();
    await expect(currentStep(a)).toHaveAccessibleName("View Approved");
  });
  await test.step("Arun (stale page) rejects: refused with 'just approved by Asha … Reload'; nothing is overwritten; his page catches up", async () => {
    await b.getByRole("button", { name: "Reject Race glue" }).click();
    await b.getByRole("textbox", { name: "Reason Race glue" }).fill("not needed this month");
    await headBtn(b, "Submit decision").click();
    const dialog = b.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Submit" }).click();
    await expect(b.getByText(`was just approved by ${asha.name}. Reload it to see where it stands now, then decide again.`).first()).toBeVisible();
    const mr2 = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr2.items[0].review.decision).toBe("approved");
    if (await dialog.isVisible()) await dialog.getByRole("button", { name: /Back|Cancel|Close/ }).first().click();
    await expect(currentStep(b)).toHaveAccessibleName("View Approved");
  });
});

// needs the rebuilt production step (2026-12-24): a job's MR nets stock, an MR for stock does not
test.skip("Stock covers the line: approved with 'Nothing to buy (in stock)', no Send for RFQ; Edit only offers its decision", async ({ team, seed }) => {
  test.info().annotations.push({ type: "proves", description: "An approved Job Card line the store already holds is not sent to purchasing; the page says why." });
  const jc = await seed.seedJobCard();
  await seed.seedStock({ itemName: "Stocked glue", quantity: 80, rate: 100, unit: "Kg", batchNumber: "SG1" });
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const { mrId } = await submittedJobCardMr(raviApi, jc.id, [other("Stocked glue", 50)]);
  const page = await team.page("approver");
  await page.goto(`/admin/inventory/review/${mrId}`);
  await expect(itemsRow(page, "Stocked glue")).toContainText(/80\s*now/);
  await headBtn(page, "Edit").click();
  await page.getByRole("button", { name: "Approve Stocked glue" }).click();
  await headBtn(page, "Submit decision").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Submit" }).click();
  // Every step done: Approved, nothing left to decide or send
  await expect(pillOf(page)).toHaveText("Approved");
  await expect(page.getByRole("button", { name: "View Approved" })).toBeVisible();
  await expect(page.locator("button[aria-current='step']")).toHaveCount(0);
  // Nothing to send; Edit stays for Edit decisions (user decision 2026-10-25): the decision as it stands, no Send button
  await headBtn(page, "Edit").click();
  await expect(page.getByRole("button", { name: "Approve Stocked glue" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Send Stocked glue for RFQ" })).toHaveCount(0);
  await expect(headBtn(page, "Save")).toBeDisabled();
  await headBtn(page, "Cancel").click();
  await expect(itemsRow(page, "Stocked glue")).toContainText("Nothing to buy (in stock)");
  await expect(itemsRow(page, "Stocked glue")).toContainText(/80\s*at review/);
  await expect(page.getByRole("button", { name: "Send Stocked glue for RFQ" })).toHaveCount(0);
  const mr = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
  expect(mr.items[0].stockAtReview).toMatchObject({ available: 80, toRfq: 0 });
  const res = await ashaApi.try.post(`/inventory/material-requisition/${mrId}/send-for-rfq`);
  expect(res.status).toBe(400);
  expect(res.message).toMatch(/nothing|Nothing/);
  const waiting = rowsOf(await (await team.api("buyer")).get("/inventory/rfq", { rfqStatus: "waiting_for_rfq", limit: 200 })).filter((r) => String(r.materialRequisition?._id) === mrId);
  expect(waiting).toHaveLength(0);
});
