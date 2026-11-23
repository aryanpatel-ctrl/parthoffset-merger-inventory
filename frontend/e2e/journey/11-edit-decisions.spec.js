/**
 * Edit decisions (Inventory › Review on an approved MR, user decision 2026-10-25), as the approvers work it (Asha,
 * the approver; Ravi, the requester; Bharat, the buyer; Suresh, a supervisor who raises MRs and may approve others'):
 * Edit shows every line's decision as it stands; a change asks its reason; Save writes only the changed line, records
 * the change in the activity and saves the figures at that moment; a line an RFQ holds is greyed with the RFQ named; a
 * line sent for RFQ is greyed until Undo send (rule of 2026-10-25); the requester's Edit is greyed with the reason.
 */
import { test, expect, day, idOf, headBtn, currentStep, toast, expectActivity, activityOf, approvedMr } from "./support";

test.use({ actionTimeout: 15_000 });

const other = (itemName, quantity, unit = "Kg") => ({ itemType: "other", itemName, quantity, unit });
const itemsRow = (page, name) => page.locator("#mr-items").getByRole("row", { name: new RegExp(name) });
const heldRow = (page, name) => page.locator("#mr-held").getByRole("row", { name: new RegExp(name) });

test("Approved MR: Edit → current decisions active → Hold with a reason → Save; lines in an RFQ / sent for RFQ are locked", async ({ team, admin }) => {
  test.info().annotations.push(
    { type: "proves", description: "Edit decisions starts from the decisions as they stand, asks a reason for the change, writes only the changed line, and records who changed what." },
    { type: "proves", description: "A line an RFQ holds cannot be changed: its buttons are greyed and the RFQ is named; a line sent for RFQ is greyed until Undo send." },
  );
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const bharatApi = await team.api("buyer");
  const asha = await team.user("approver");
  const sup = idOf(await admin.post("/supplier", { supplierName: "Edit Decision Traders", itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
  const { mrId, mr } = await approvedMr({ requester: raviApi, approver: ashaApi }, [other("Edit glue", 40), other("Edit tape", 20, "Nos"), other("Edit thread", 10)], { send: false });
  // Glue and thread sent for RFQ (the glue then in an RFQ); the tape approved, not sent
  const lineOf = (name) => String(mr.items.find((l) => l.itemName === name)._id);
  await ashaApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`, { lineIds: [lineOf("Edit glue"), lineOf("Edit thread")] });
  const rfq = await bharatApi.post("/inventory/rfq", {
    materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: sup }],
    items: [{ itemType: "other", itemName: "Edit glue", quantity: 40, unit: "Kg", mrItemIndex: 0 }],
  });
  const rfqNo = (await bharatApi.get(`/inventory/rfq/${idOf(rfq)}`)).rfqNumber;
  const tapeBefore = mr.items.find((l) => l.itemName === "Edit tape");
  const page = await team.page("approver");

  await test.step("Review opens on step 3 in view mode; Edit shows Approve active on every line and Save greyed until a change", async () => {
    await page.goto(`/admin/inventory/review/${mrId}`);
    await expect(page.getByRole("button", { name: "View Approved" })).toBeVisible();
    await expect(page.getByText("Approved items (3)")).toBeVisible();
    await headBtn(page, "Edit").click();
    for (const n of ["Edit glue", "Edit tape", "Edit thread"]) {
      await expect(page.getByRole("button", { name: `Approve ${n}` })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("button", { name: `Hold ${n}` })).toHaveAttribute("aria-pressed", "false");
    }
    await expect(headBtn(page, "Save")).toBeDisabled();
  });

  await test.step("The glue is in an RFQ: greyed, the RFQ named; the thread is sent for RFQ: greyed until Undo send", async () => {
    await expect(page.getByRole("button", { name: "Hold Edit glue" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Reject Edit glue" })).toBeDisabled();
    await expect(itemsRow(page, "Edit glue")).toContainText(`In ${rfqNo}: cancel it first`);
    await expect(page.getByRole("button", { name: "Hold Edit thread" })).toBeDisabled();
    await expect(itemsRow(page, "Edit thread")).toContainText("Sent for RFQ: Undo send first, or the buyer sends it back");
    await expect(page.getByRole("button", { name: "Hold Edit tape" })).toBeEnabled();
    // Undo send on the thread (no RFQ uses it): its decision can be changed again
    await page.getByRole("button", { name: "Undo send Edit thread" }).click();
    await expect(page.getByRole("button", { name: "Hold Edit thread" })).toBeEnabled();
    await expect(itemsRow(page, "Edit thread")).not.toContainText("Undo send first");
    await expect(page.getByRole("button", { name: "Approve Edit thread" })).toHaveAttribute("aria-pressed", "true");
  });

  await test.step("Hold the tape: Save without a reason is refused on its line; with the reason it is saved", async () => {
    await page.getByRole("button", { name: "Hold Edit tape" }).click();
    await expect(page.getByRole("button", { name: "Hold Edit tape" })).toHaveAttribute("aria-pressed", "true");
    await headBtn(page, "Save").click();
    // Said under the line (no toast as well)
    await expect(page.getByText("Give the reason for putting it on hold", { exact: true })).toBeVisible();
    await expect(toast(page, "Check the decisions")).toHaveCount(0);
    expect((await ashaApi.get(`/inventory/material-requisition/${mrId}`)).items.find((l) => l.itemName === "Edit tape").review.decision).toBe("approved");
    await page.getByRole("textbox", { name: "Reason Edit tape" }).fill("client payment pending");
    await headBtn(page, "Save").click();
    await expect(toast(page, "1 decision changed")).toBeVisible();
    // Back in view mode, the page shows the MR as saved: the tape waits for a decision, the others are unchanged
    await expect(headBtn(page, "Edit")).toBeVisible();
    await expect(page.getByText("Waiting for your decision (1)")).toBeVisible();
    await expect(heldRow(page, "Edit tape")).toContainText("On hold");
    await expect(itemsRow(page, "Edit thread")).toBeVisible();
  });

  await test.step("Saved: only the tape changed; figures saved at this moment; the activity says who changed what", async () => {
    const now = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    const tape = now.items.find((l) => l.itemName === "Edit tape");
    expect(tape.review).toMatchObject({ decision: "hold", reason: "client payment pending" });
    expect(tape.rfqSendPending).toBe(false);
    expect(new Date(tape.stockAtReview.at).getTime()).toBeGreaterThan(new Date(tapeBefore.stockAtReview.at).getTime());
    expect(tape.stockAtReview).toMatchObject({ available: 0, toRfq: 20 });
    expect(now.items.filter((l) => l.itemName !== "Edit tape").map((l) => l.review.decision)).toEqual(["approved", "approved"]);
    expect(now.mrStatus).toBe("approved");
    await expect(heldRow(page, "Edit tape")).toContainText(/at review/);
    const text = "changed Edit tape from Approved to On hold: client payment pending";
    await expectActivity(ashaApi, "mr", mrId, { name: asha.name, text });
    await expect(activityOf(page)).toContainText(text);
  });

  await test.step("Edit again: the tape starts on Hold; approving it again releases it (Send for RFQ on its line)", async () => {
    await headBtn(page, "Edit").click();
    await expect(page.getByRole("button", { name: "Hold Edit tape" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("client payment pending").first()).toBeVisible();
    await page.getByRole("button", { name: "Approve Edit tape" }).click();
    await headBtn(page, "Save").click();
    await expect(toast(page, "1 decision changed")).toBeVisible();
    await expect(page.getByText(/Waiting for your decision/)).toHaveCount(0);
    await headBtn(page, "Edit").click();
    await expect(page.getByRole("button", { name: "Send Edit tape for RFQ" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send Edit thread for RFQ" })).toBeVisible();
    const now = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    expect(now.items.find((l) => l.itemName === "Edit tape")).toMatchObject({ rfqSendPending: true, review: { decision: "approved" } });
  });
});

test("The requester (a supervisor who may approve) sees Edit greyed on his own approved MR", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "Segregation of duties on Edit decisions: the requester never changes the decisions on his own MR, on screen or through the API." });
  const suresh = await team.api("supervisor");
  const ashaApi = await team.api("approver");
  const { mrId, mr } = await approvedMr({ requester: suresh, approver: ashaApi }, [other("Own edit glue", 5)], { send: false });
  const page = await team.page("supervisor");
  await page.goto(`/admin/inventory/review/${mrId}`);
  await expect(currentStep(page)).toHaveAccessibleName("View Approved");
  const edit = headBtn(page, "Edit");
  await expect(edit).toBeDisabled();
  await edit.hover({ force: true });
  await expect(page.getByRole("tooltip", { name: "You raised this MR: only a role with 'Approve own MR' may decide it" })).toBeVisible();
  const res = await suresh.try.put(`/inventory/material-requisition/${mrId}/review-lines/edit`, {
    lines: [{ lineId: String(mr.items[0]._id), decision: "hold", reason: "my own change" }],
  });
  expect(res.status).toBe(403);
});

test("Every item in an RFQ: nothing to change, Edit greyed with the reason", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "When every line is held by an RFQ (no Undo send possible), Review offers no Edit and says why." });
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const bharatApi = await team.api("buyer");
  const sup = idOf(await admin.post("/supplier", { supplierName: "All Locked Traders", itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
  const { mrId } = await approvedMr({ requester: raviApi, approver: ashaApi }, [other("Locked glue", 12)]);
  await bharatApi.post("/inventory/rfq", {
    materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: sup }],
    items: [{ itemType: "other", itemName: "Locked glue", quantity: 12, unit: "Kg", mrItemIndex: 0 }],
  });
  const page = await team.page("approver");
  await page.goto(`/admin/inventory/review/${mrId}`);
  await expect(page.getByRole("button", { name: "View Approved" })).toBeVisible();
  const edit = headBtn(page, "Edit");
  await expect(edit).toBeDisabled();
  await edit.hover({ force: true });
  await expect(page.getByRole("tooltip", { name: "Every item is sent for RFQ or in an RFQ / PO: nothing to change here" })).toBeVisible();
});
