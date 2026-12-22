/**
 * Per-line review in Inventory › Review: the approver approves (one item for less), holds and rejects items of
 * one MR, ticks several items to decide them together, and later releases the held item; the MR page shows each
 * decision. Paper sizes (inches) also show in cm on the MR form and the MR page.
 */
import { test, expect, pillOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

const submittedMr = async (api, items) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "bulk_discount", text: "season build" }, requestingDepartment: "production",
    requiredDate: day(10), items,
  });
  await api.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  return idOf(mr);
};
const other = (itemName, quantity) => ({ itemType: "other", itemName, quantity, unit: "Nos" });

test("Review: screens approved for less, screws held, sockets rejected; the held item is released later", async ({ page, pageAs, api, seed }) => {
  const mrId = await submittedMr(api, [other("Screen", 500), other("Screw", 1000), other("Socket", 200)]);
  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  // Opens in view mode (like the MR page): nothing can be decided until Edit
  await expect(approver.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  await expect(approver.getByRole("button", { name: "Approve Screen" })).toHaveCount(0);
  await expect(approver.getByRole("button", { name: "Submit decision" })).toHaveCount(0);
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(approver.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  // Step 2 Review (a pending MR opens here): nothing chosen beforehand, one button (Submit decision), and the stock
  // columns beside each item
  await expect(approver.getByRole("button", { name: "View Review" })).toHaveAttribute("aria-current", "step");
  await expect(approver.getByRole("button", { name: "Submit decision" })).toBeVisible();
  await expect(approver.getByRole("button", { name: "Approve…" })).toHaveCount(0);
  await expect(approver.getByRole("button", { name: "Reject…" })).toHaveCount(0);
  await expect(approver.getByRole("button", { name: "Approve Screen" })).toHaveAttribute("aria-pressed", "false");
  await expect(approver.getByRole("columnheader", { name: "Available" })).toBeVisible();
  await expect(approver.getByRole("columnheader", { name: "To RFQ" })).toBeVisible();
  // Submit decision waits until every item has a decision
  await expect(approver.getByRole("button", { name: "Submit decision" })).toBeDisabled();
  // A decision clicked again is unselected
  await approver.getByRole("button", { name: "Approve Screen" }).click();
  await expect(approver.getByRole("button", { name: "Approve Screen" })).toHaveAttribute("aria-pressed", "true");
  await approver.getByRole("button", { name: "Approve Screen" }).click();
  await expect(approver.getByRole("button", { name: "Approve Screen" })).toHaveAttribute("aria-pressed", "false");
  await expect(approver.getByRole("spinbutton", { name: "Approved quantity Screen" })).toHaveCount(0);

  await approver.getByRole("button", { name: "Approve Screen" }).click();
  // More than asked (or 0) is caught while typing: red, the reason box waits until the quantity is right
  const screenQty = approver.getByRole("spinbutton", { name: "Approved quantity Screen" });
  await screenQty.fill("2100000");
  await expect(approver.getByText("More than the 500 asked")).toBeVisible();
  await expect(screenQty).toHaveAttribute("aria-invalid", "true");
  await expect(approver.getByRole("textbox", { name: "Reason Screen" })).toHaveCount(0);
  await screenQty.fill("0");
  await expect(approver.getByText("Approve more than 0, or reject the item")).toBeVisible();
  await screenQty.fill("300");
  await expect(approver.getByText("More than the 500 asked")).toHaveCount(0);
  await approver.getByRole("button", { name: "Hold Screw" }).click();
  await expect(approver.getByRole("button", { name: "Submit decision" })).toBeDisabled();
  await approver.getByRole("button", { name: "Reject Socket" }).click();
  await expect(approver.getByRole("button", { name: "Submit decision" })).toBeEnabled();
  // A cut or a rejection needs its reason first
  await approver.getByRole("button", { name: "Submit decision" }).click();
  await expect(approver.getByText("Give the reason for approving less", { exact: true })).toBeVisible();
  await expect(approver.getByText("Give the reason for rejecting it", { exact: true })).toBeVisible();
  await approver.getByRole("textbox", { name: "Reason Screen" }).fill("only 300 phones this month");
  // Hold is just the status: no date, no reason asked
  await expect(approver.getByRole("textbox", { name: "Reason Screw" })).toHaveCount(0);
  await expect(approver.getByLabel("Hold until Screw")).toHaveCount(0);
  await approver.getByRole("textbox", { name: "Reason Socket" }).fill("old model, not needed");

  await approver.getByRole("button", { name: "Submit decision" }).click();
  const dialog = approver.getByRole("alertdialog");
  await expect(dialog.getByTestId("decision-summary")).toHaveText("1 approved (1 for less), 1 on hold, 1 rejected");
  // No comment box: the dialog only confirms the summary (user decision 2026-10-23)
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Submit" }).click();
  // Step 3 Approved: the page stays; only the approved item, with Send for RFQ in its RFQ column; the held item below
  await expect(approver.locator("#mr-items").getByRole("columnheader", { name: "RFQ", exact: true })).toBeVisible();
  // Back in view mode after the decision: "Not sent", no button until Edit
  await expect(approver.locator("#mr-items").getByRole("row", { name: /Screen/ })).toContainText("Not sent");
  await expect(approver.getByRole("button", { name: "Send Screen for RFQ" })).toHaveCount(0);
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(approver.getByRole("button", { name: "Send Screen for RFQ" })).toBeVisible();
  await expect(approver.getByText("Approved items (1)")).toBeVisible();
  await expect(approver.locator("#mr-items").getByRole("row", { name: /Screen/ })).toContainText("300");
  await expect(approver.locator("#mr-items").getByRole("row", { name: /Socket/ })).toHaveCount(0);
  await expect(approver.getByText("Waiting for your decision (1)")).toBeVisible();

  const mr = await api.get(`/inventory/material-requisition/${mrId}`);
  expect(mr.mrStatus).toBe("approved");
  const reviewOf = (name) => mr.items.find((l) => l.itemName === name).review;
  expect(reviewOf("Screen")).toMatchObject({ decision: "approved", approvedQty: 300 });
  expect(reviewOf("Screw")).toMatchObject({ decision: "hold" });
  expect(reviewOf("Socket")).toMatchObject({ decision: "rejected" });
  const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  // Still to buy (toBuy); the RFQ side takes it once it is sent for RFQ
  expect(plan.items.map((p) => [p.itemName, p.toBuy])).toEqual([["Screen", 300], ["Screw", 0], ["Socket", 0]]);

  // The MR's own page shows the requirement only (user decision 2026-10-22): Submitted for approval, the quantities
  // asked, and no approval decisions (those are in Inventory › Review)
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  // A rejected item waits for the requester: "Partly rejected" (third step Rejected items)
  await expect(pillOf(page)).toHaveText("Partly rejected");
  await page.getByRole("button", { name: "View Submitted for approval" }).click();
  await expect(page.getByRole("row", { name: /Screen/ })).toContainText("500");
  await expect(page.getByRole("row", { name: /Screen/ })).not.toContainText("Approved 300 of 500");
  await expect(page.getByRole("row", { name: /Screw/ })).not.toContainText("On hold");
  await expect(page.getByRole("row", { name: /Socket/ })).not.toContainText("Rejected");
  await expect(page.getByText("1 approved (1 for less), 1 on hold, 1 rejected")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Submitted for approval/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Approved/ })).toHaveCount(0);
  // An earlier step clicked: no box under the steps (the page itself shows the MR as asked)
  await page.getByRole("button", { name: "View Fill Form" }).click();
  await expect(page.getByText("Items asked")).toHaveCount(0);
  await expect(page.getByText("Requirement from")).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Screen/ })).toContainText("500");

  // Not sent yet: not on the RFQ page. Send for RFQ puts it there
  const rowsOf = (x) => (Array.isArray(x) ? x : x?.data || []);
  const waitingRows = async () => rowsOf(await api.get("/inventory/rfq?rfqStatus=waiting_for_rfq&limit=200")).filter((r) => String(r.materialRequisition?._id) === mrId);
  expect(await waitingRows()).toHaveLength(0);
  await approver.getByRole("button", { name: "Send Screen for RFQ" }).click();
  await expect(approver.getByRole("button", { name: "Send Screen for RFQ" })).toHaveCount(0);
  await expect(approver.locator("#mr-items").getByRole("row", { name: /Screen/ })).toContainText("Sent");
  // Screen sent; Screw still on hold: the notice says only that (no RFQ / PO progress on Review)
  await expect(approver.locator("[data-notice]")).toContainText("1 item is on hold");
  await expect(approver.locator("[data-notice]")).not.toContainText("not in an RFQ");
  expect((await api.get(`/inventory/material-requisition/${mrId}`)).awaitingRfqSend).toBe(false);
  expect(await waitingRows()).toHaveLength(1);

  // The held item is decided later on the same page (Edit decisions, 2026-10-25): every line shows its decision as it
  // stands (Screen sent: Approve active), Save waits for a change
  await expect(approver.getByRole("button", { name: "Approve Screen" })).toHaveAttribute("aria-pressed", "true");
  await expect(approver.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await approver.getByRole("button", { name: "Approve Screw" }).click();
  await approver.getByRole("button", { name: "Save", exact: true }).click();
  await expect(approver.getByText(/Waiting for your decision/)).toHaveCount(0);
  await expect.poll(async () => (await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`)).items.find((p) => p.itemName === "Screw").toBuy).toBe(1000);
  // The newly approved item gets its own Send for RFQ (Edit again); the one sent before stays sent
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(approver.getByRole("button", { name: "Send Screw for RFQ" })).toBeVisible();
  await expect(approver.getByRole("button", { name: "Send Screen for RFQ" })).toHaveCount(0);
});

test("Review: tick several items and hold them together; everything held keeps the MR in review", async ({ api, pageAs, seed }) => {
  const mrId = await submittedMr(api, [other("Glue", 40), other("Tape", 20), other("Thread", 10)]);
  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await approver.getByRole("checkbox", { name: "Select Glue" }).check({ force: true });
  await approver.getByRole("checkbox", { name: "Select Tape" }).check({ force: true });
  await approver.getByRole("button", { name: "Hold selected" }).click();
  await expect(approver.getByRole("button", { name: "Hold Glue" })).toHaveAttribute("aria-pressed", "true");
  await expect(approver.getByRole("button", { name: "Hold Tape" })).toHaveAttribute("aria-pressed", "true");
  await expect(approver.getByRole("button", { name: "Approve Thread" })).toHaveAttribute("aria-pressed", "false");
  // Select all, hold all
  await approver.getByText("Select all").click();
  await approver.getByRole("button", { name: "Hold selected" }).click();
  await approver.getByRole("button", { name: "Submit decision" }).click();
  const dialog = approver.getByRole("alertdialog");
  await expect(dialog.getByTestId("decision-summary")).toHaveText("3 on hold");
  // No comment box: the dialog only confirms the summary (user decision 2026-10-23)
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Submit" }).click();
  await expect(approver).toHaveURL(/\/admin\/inventory\/review(\?.*)?$/);
  const mr = await api.get(`/inventory/material-requisition/${mrId}`);
  expect(mr.mrStatus).toBe("under_review");
  expect(mr.items.every((l) => l.review?.decision === "hold")).toBe(true);
});

test("Paper size: inches with cm beside them on the MR form, and on the MR page", async ({ page, api, seed }) => {
  // The form is a running job's extra material request: its line is the Job Card's paper
  const jc = await seed.seedJobCard();
  await page.goto(`/admin/inventory/material-requisition/new?jobCardId=${jc.id}`);
  await expect(page.getByText("From Job Card · enter the extra quantity")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("columnheader", { name: "LENGTH (IN)" })).toBeVisible();
  // Its size is the paper master's, shown on the line in inches with mm, and not typed here
  const row = page.getByRole("tabpanel").getByRole("row").nth(1);
  await expect(row).toContainText("23.00 (584.20 mm)×36.00 (914.40 mm)");
  await expect(row.getByRole("spinbutton", { name: "Length" })).not.toBeEditable();

  const mrId = await submittedMr(api, [{ itemType: "paper", itemName: "Art Card", paperType: "Art Card", gsm: 300, length: 36, width: 23, quantity: 100, unit: "Sheets" }]);
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(page.getByRole("row", { name: /Art Card/ })).toContainText("36×23 in (91.44×58.42 cm)");
});

test("Review list: the pencil opens the review in edit mode", async ({ api, pageAs, seed }) => {
  const mrId = await submittedMr(api, [other("Pencil probe", 5)]);
  const mr = await api.get(`/inventory/material-requisition/${mrId}`);
  const approver = await pageAs(seed.approver.token);
  await approver.goto("/admin/inventory/review");
  const row = approver.getByRole("row").filter({ hasText: mr.requisitionNo });
  // The pencil: Edit in the row's ⋮ Actions menu (owner 2026-12-21: every list as Sales Order Booking)
  await row.getByRole("button", { name: "Actions" }).click();
  const pencil = approver.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit", exact: true });
  await expect(pencil).toBeEnabled();
  await pencil.click();
  await expect(approver).toHaveURL(new RegExp(`/inventory/review/${mrId}$`));
  // Straight in edit mode: Cancel and Submit decision, no Edit
  await expect(approver.getByRole("button", { name: "Submit decision" })).toBeVisible();
  await expect(approver.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await expect(approver.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
});

test("Review list: four statuses from the items, the decision counts, and '>' opens the items with their decisions", async ({ api, apiAs, pageAs, seed }) => {
  const mrId = await submittedMr(api, [other("Rivet", 100), other("Washer", 50), other("Spring", 30), other("Clip", 10)]);
  const mr = await api.get(`/inventory/material-requisition/${mrId}`);
  const lineOf = (name) => mr.items.find((l) => l.itemName === name)._id;
  const approverApi = await apiAs(seed.approver.token);
  await approverApi.post(`/inventory/material-requisition/${mrId}/review-lines`, { lines: [
    { lineId: lineOf("Rivet"), decision: "approved" },
    { lineId: lineOf("Washer"), decision: "approved", approvedQty: 40, reason: "forty is enough" },
    { lineId: lineOf("Spring"), decision: "hold", reason: "check the old stock" },
    { lineId: lineOf("Clip"), decision: "rejected", reason: "design changed" },
  ] });

  const approver = await pageAs(seed.approver.token);
  await approver.goto("/admin/inventory/review?tab=all");
  const group = approver.getByRole("group", { name: "Review status" });
  await expect(group.getByRole("button")).toHaveText(["Pending review", "In process", "Approved", "Rejected"]);
  for (const b of await group.getByRole("button").all()) await expect(b).toHaveAttribute("data-count", /^\d+$/);
  const row = approver.getByRole("row").filter({ hasText: mr.requisitionNo }).first();
  // A mix (approved, on hold, rejected): In process, with the counts under it
  await expect(row).toContainText("In process");
  await expect(row).toContainText("2 approved · 1 on hold · 1 rejected");
  // ">" before the ID: the items under the row, in columns
  await row.getByRole("button", { name: `Show items of ${mr.requisitionNo}` }).click();
  const items = approver.getByRole("table", { name: `Items of ${mr.requisitionNo}` });
  await expect(items.getByRole("columnheader")).toHaveText(["No", "Item", "Asked", "Approved", "Decision", "Reason", "Decided by · when", "Sent for RFQ"]);
  await expect(items.getByRole("row", { name: /Rivet/ })).toContainText("Approved");
  await expect(items.getByRole("row", { name: /Rivet/ })).toContainText("Not sent");
  await expect(items.getByRole("row", { name: /Washer/ })).toContainText("Approved for less");
  await expect(items.getByRole("row", { name: /Washer/ })).toContainText("forty is enough");
  await expect(items.getByRole("row", { name: /Spring/ })).toContainText("On hold");
  await expect(items.getByRole("row", { name: /Clip/ })).toContainText("Rejected");
  await expect(items.getByRole("row", { name: /Clip/ })).toContainText("design changed");
  await expect(items.getByRole("row", { name: /Clip/ })).toContainText(/Approver/);
  // Closed again
  await approver.getByRole("button", { name: `Hide items of ${mr.requisitionNo}` }).click();
  await expect(items).toHaveCount(0);
  // The In process button lists it; Approved does not
  await group.getByRole("button", { name: /^In process/ }).click();
  await expect(approver.getByRole("row").filter({ hasText: mr.requisitionNo })).toHaveCount(1);
  await group.getByRole("button", { name: /^Approved/ }).click();
  await expect(approver.getByRole("row").filter({ hasText: mr.requisitionNo })).toHaveCount(0);
});
