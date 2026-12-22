/**
 * Material Requisition, as the store and production people raise it (Ravi the requester, Suresh the supervisor
 * who also approves other people's MRs): what the form refuses before anything is saved, a draft changed, kept,
 * refreshed and deleted, two submits at once, the requester deciding his own MR, and the Job Card paper limit.
 */
import {
  test, expect, pillOf, day, ddmmyyyy, idOf, rowsOf, headBtn, headButtons, currentStep, toast,
  expectActivity, jobCardPaperLine, formatNumber, CONTROL,
} from "./support";

test.use({ actionTimeout: 15_000 });

const advance = (items, extra = {}) => ({
  origin: "advance_purchase", purpose: { category: "safety_stock", text: "two weeks of buffer" }, requestingDepartment: "production",
  requiredDate: day(10), items, ...extra,
});
// The MRs the form saved: the one MR list holds the Job Card's own MR too (owner 2026-11-11), left out here
const mrsOf = async (client) => rowsOf(await client.get("/inventory/material-requisition", { limit: 200 })).filter((m) => !m.systemDemand);

/** The new extra material request form, filled up to its line, the Job Card's own paper (reason, department, date) */
const openAdvanceForm = async (page) => {
  const jc = await (await page.request.post(`${CONTROL}/seed-job-card`, { data: {} })).json();
  await page.goto(`/admin/inventory/material-requisition/new?jobCardId=${jc.id}`);
  await expect(page.getByText("From Job Card · enter the extra quantity")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Select reason" }).click();
  await page.getByRole("menuitem", { name: /Wastage/ }).click();
  await page.getByPlaceholder("e.g. 300 sheets spoiled in make-ready on the press").fill("Spoilt in make-ready");
  await page.getByRole("button", { name: "Select Department" }).click();
  await page.getByRole("menuitem", { name: "Printing" }).click();
  await expect(page.getByRole("menuitem", { name: "Printing" })).toBeHidden();
  await page.getByRole("textbox", { name: "Required Date" }).fill(ddmmyyyy(10));
  return page.getByRole("tabpanel").getByRole("row").nth(1);
};

test("New extra material request: an empty form names every missing field and saves nothing", async ({ team, seed }) => {
  test.info().annotations.push({ type: "proves", description: "The requester is told each required field (department, the extra quantity) before anything reaches the server." });
  const page = await team.page("requester");
  const ravi = await team.api("requester");
  const jc = await seed.seedJobCard();
  await page.goto(`/admin/inventory/material-requisition/new?jobCardId=${jc.id}`);
  await expect(page.getByText("From Job Card · enter the extra quantity")).toBeVisible({ timeout: 15_000 });
  await test.step("Save as Draft on the empty form: department and the extra quantity are named", async () => {
    await page.getByRole("button", { name: "Save as Draft" }).click();
    // Under its field, and no toast as well (TEAM rule: a field check is shown on its field only)
    const fieldError = (text) => page.locator(".chakra-form__error-message").filter({ hasText: text });
    await expect(fieldError("Requesting Department is required")).toBeVisible();
    await expect(page.locator(".chakra-alert").filter({ hasText: "Requesting Department is required" })).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: "Enter the extra quantity for at least one item" })).toBeVisible();
    await expect(page).toHaveURL(/\/material-requisition\/new\?jobCardId=/);
    expect(await mrsOf(ravi)).toHaveLength(0);
  });
  await test.step("Department chosen, the quantity still left blank: still nothing is saved", async () => {
    await page.getByRole("button", { name: "Select Department" }).click();
    await page.getByRole("menuitem", { name: "Printing" }).click();
    await expect(page.getByRole("menuitem", { name: "Printing" })).toBeHidden();
    await page.getByRole("button", { name: "Save as Draft" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Enter the extra quantity for at least one item" })).toBeVisible();
    expect(await mrsOf(ravi)).toHaveLength(0);
  });
});

test("Extra material request: quantity 0 and -5 ask nothing and save nothing; the API refuses them; 1,00,00,000 Kg is kept exactly and printed with Indian grouping", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "Zero / negative quantities never reach the server from the form; a very large quantity round-trips exactly and is shown as 1,00,00,000." });
  const page = await team.page("requester");
  const ravi = await team.api("requester");
  const row = await openAdvanceForm(page);
  for (const bad of ["0", "-5"]) {
    await test.step(`Quantity ${bad}: not asked ('Enter the extra quantity'), nothing saved`, async () => {
      await row.getByPlaceholder("Qty").fill(bad);
      await page.getByRole("button", { name: "Save as Draft" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Enter the extra quantity for at least one item" })).toBeVisible();
      await expect(page).toHaveURL(/\/material-requisition\/new\?jobCardId=/);
      expect(await mrsOf(ravi)).toHaveLength(0);
    });
  }
  await test.step("The API refuses the same (400 'Quantity must be a positive number')", async () => {
    for (const quantity of [0, -5]) {
      const res = await ravi.try.post("/inventory/material-requisition", advance([{ itemType: "other", itemName: "Binding glue", quantity, unit: "Kg" }]));
      expect(res.status).toBe(400);
      expect(res.message).toBe("Quantity must be a positive number");
    }
  });
  await test.step("1,00,00,000 Kg on a requisition: saved exactly, its page prints 1,00,00,000 Kg", async () => {
    const made = await ravi.post("/inventory/material-requisition", advance([{ itemType: "other", itemName: "Binding glue", quantity: 10000000, unit: "Kg" }]));
    const mr = await ravi.get(`/inventory/material-requisition/${idOf(made)}`);
    expect(mr.items[0]).toMatchObject({ itemName: "Binding glue", quantity: 10000000, unit: "Kg" });
    await page.goto(`/admin/inventory/material-requisition/${idOf(made)}`);
    await expect(page.getByRole("row", { name: /Binding glue/ }).first()).toContainText(new RegExp(`${formatNumber(10000000)}\\s*Kg`));
    expect(formatNumber(10000000)).toBe("1,00,00,000");
  });
});
test("Draft MR: Cancel drops an edit, a refresh mid-edit keeps only what was saved, Save is recorded in the activity", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "Unsaved edits never leak into the MR (Cancel / refresh); a saved change is in the database and in the activity with who and when." });
  const ravi = await team.user("requester");
  const raviApi = await team.api("requester");
  const mrId = idOf(await raviApi.post("/inventory/material-requisition", advance([{ itemType: "other", itemName: "Edit glue", quantity: 6, unit: "Kg" }])));
  const page = await team.page("requester");
  const remarks = page.getByPlaceholder("Notes or special instructions");
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Draft");
  expect(await headButtons(page)).toEqual(["Edit"]);

  await test.step("Edit → type → Cancel: the text is gone, the page is read-only again", async () => {
    await headBtn(page, "Edit").click();
    await remarks.fill("not wanted");
    await expect(pillOf(page)).toHaveText("Not saved");
    expect(await headButtons(page)).toEqual(["Cancel", "Save"]);
    await headBtn(page, "Cancel").click();
    // Something typed and not saved: asked first (Keep editing keeps it, Discard drops it)
    await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
    await expect(remarks).toHaveCount(0);
    expect((await raviApi.get(`/inventory/material-requisition/${mrId}`)).remarks || "").toBe("");
  });
  await test.step("Edit → type → browser refresh: nothing was saved, the page opens read-only", async () => {
    await headBtn(page, "Edit").click();
    await remarks.fill("typed but never saved");
    await page.reload();
    await expect(pillOf(page)).toHaveText("Draft");
    await expect(remarks).toHaveCount(0);
    await expect(page.getByText("typed but never saved")).toHaveCount(0);
    expect((await raviApi.get(`/inventory/material-requisition/${mrId}`)).remarks || "").toBe("");
  });
  await test.step("Edit → type → Save: saved, still in edit mode with Submit for approval; the activity says who changed Remarks", async () => {
    await headBtn(page, "Edit").click();
    await remarks.fill("Deliver to press 2");
    await headBtn(page, "Save").click();
    await expect(headBtn(page, "Submit for approval")).toBeVisible();
    expect((await raviApi.get(`/inventory/material-requisition/${mrId}`)).remarks).toBe("Deliver to press 2");
    await expectActivity(raviApi, "mr", mrId, { name: ravi.name, text: /changed the value of Remarks|Remarks/ });
  });
});

test("Draft MR deleted from the MR list; a submitted MR can no longer be changed (API refuses with the reason)", async ({ team, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Delete works on a draft from the list (asked first); once submitted, a change is refused with a message saying how to change it." });
  const raviApi = await team.api("requester");
  // The MR list holds extra material requests: a draft one of a running job
  const jc = await seed.seedJobCard();
  const draft = await raviApi.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "spoilt in make-ready" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Delete glue", quantity: 3, unit: "Kg" }] });
  const draftNo = draft.requisitionNo || draft.data?.requisitionNo;
  const page = await team.page("requester");
  await test.step("MR list → the draft's delete button → confirm: the draft is gone (list and API)", async () => {
    await page.goto("/admin/inventory/material-requisition");
    const row = page.getByRole("row").filter({ hasText: draftNo });
    await expect(row).toHaveCount(1);
    // Row actions behind ⋮: View, Edit, Delete
    await row.getByRole("button", { name: "Actions" }).click();
    await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Delete", exact: true }).click();
    const confirm = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ hasText: "Are you sure you want to delete this Material Requisition?" });
    await expect(confirm).toBeVisible();
    // Delete waits for the reason
    await expect(confirm.getByRole("button", { name: "Delete" })).toBeDisabled();
    await confirm.getByRole("button", { name: "Select Reason" }).click();
    await page.getByRole("menuitem").first().click();
    await page.keyboard.press("Escape");
    await expect(confirm.getByRole("button", { name: "Delete" })).toBeEnabled();
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("row").filter({ hasText: draftNo })).toHaveCount(0);
    const gone = await raviApi.try.get(`/inventory/material-requisition/${idOf(draft)}`);
    expect(gone.status).toBe(404);
  });
  await test.step("A submitted MR: a change through the API is refused with 'waiting for review … the approver rejects it'", async () => {
    const mrId = idOf(await raviApi.post("/inventory/material-requisition", advance([{ itemType: "other", itemName: "Locked glue", quantity: 3, unit: "Kg" }])));
    await raviApi.post(`/inventory/material-requisition/${mrId}/submit`);
    const res = await raviApi.try.put(`/inventory/material-requisition/${mrId}`, { remarks: "sneaky change" });
    expect(res.status).toBe(400);
    expect(res.message).toMatch(/is waiting for review, so it cannot be changed\. To change it, the approver rejects it/);
    await page.goto(`/admin/inventory/material-requisition/${mrId}`);
    await expect(pillOf(page)).toHaveText("Submitted for approval");
    await expect(headBtn(page, "Edit")).toHaveCount(0);
  });
});

test("Submit from two windows at once: one submit, the stale window is refused with the reason and catches up", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "A double submit (two tabs, or a double click) never submits twice; the stale tab gets a clear message and shows the real state." });
  const raviApi = await team.api("requester");
  const mrId = idOf(await raviApi.post("/inventory/material-requisition", advance([{ itemType: "other", itemName: "Twice glue", quantity: 8, unit: "Kg" }])));
  const tab1 = await team.page("requester");
  const tab2 = await team.page("requester", { fresh: true });
  for (const p of [tab1, tab2]) {
    await p.goto(`/admin/inventory/material-requisition/${mrId}`);
    await headBtn(p, "Edit").click();
    await expect(headBtn(p, "Submit for approval")).toBeVisible();
  }
  await test.step("Tab 1 submits: Submitted for approval", async () => {
    await headBtn(tab1, "Submit for approval").click();
    await expect(pillOf(tab1)).toHaveText("Submitted for approval");
  });
  await test.step("Tab 2 (stale) submits: refused with the reason; it shows Submitted for approval", async () => {
    await headBtn(tab2, "Submit for approval").click();
    await expect(toast(tab2, "Could not submit")).toContainText("Cannot submit MR in 'pending_approval' status. Only draft or rejected MRs can be submitted.");
    await expect(pillOf(tab2)).toHaveText("Submitted for approval");
    const mr = await raviApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.mrStatus).toBe("pending_approval");
    const submits = (await raviApi.activity("mr", mrId)).filter((e) => /submitted this for review/.test(e.text || ""));
    expect(submits, "one 'submitted' entry").toHaveLength(1);
  });
  await test.step("Two submits at the same instant through the API: 200 + 409", async () => {
    const other = idOf(await raviApi.post("/inventory/material-requisition", advance([{ itemType: "other", itemName: "Race glue", quantity: 2, unit: "Kg" }])));
    const [a, b] = await Promise.all([raviApi.try.post(`/inventory/material-requisition/${other}/submit`), raviApi.try.post(`/inventory/material-requisition/${other}/submit`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409).message).toMatch(/was submitted in the meantime\. Reload it\./);
  });
});

test("A supervisor who may approve cannot decide his own MR: Edit greyed with the reason, the API refuses (403)", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "Segregation of duties: the requester never approves his own MR, on screen or through the API." });
  const suresh = await team.api("supervisor");
  const mrId = idOf(await suresh.post("/inventory/material-requisition", advance([{ itemType: "other", itemName: "Own glue", quantity: 5, unit: "Kg" }])));
  await suresh.post(`/inventory/material-requisition/${mrId}/submit`);
  const page = await team.page("supervisor");
  await page.goto(`/admin/inventory/review/${mrId}`);
  await test.step("Review page: Edit is there but greyed out, its tooltip says why", async () => {
    await expect(currentStep(page)).toHaveAccessibleName("View Review");
    const edit = headBtn(page, "Edit");
    await expect(edit).toBeDisabled();
    await edit.hover({ force: true });
    await expect(page.getByRole("tooltip", { name: "You raised this MR: only a role with 'Approve own MR' may decide it" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve Own glue" })).toHaveCount(0);
  });
  await test.step("API: review-lines and approve are refused with 403 and the rule", async () => {
    const mr = await suresh.get(`/inventory/material-requisition/${mrId}`);
    for (const call of [
      suresh.try.post(`/inventory/material-requisition/${mrId}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: "approved" }] }),
      suresh.try.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approving my own" }),
    ]) {
      const res = await call;
      expect(res.status).toBe(403);
      expect(res.message).toMatch(/^You requested (MR|PRQ)-\S+: only a role with 'Approve own MR' may (decide its items|approve it)\. Ask another approver, or log in as one\.$/);
    }
    expect((await suresh.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("pending_approval");
  });
});

test("Job Card paper limit: a second main MR is refused; a supplementary MR for more sheets than the Job Card is refused with the figures, and allowed as wastage", async ({ team, seed }) => {
  test.info().annotations.push({ type: "proves", description: "The Job Card's sheets are never asked twice: only a supplementary MR with a wastage reason may go above them, and the refusal names the figures." });
  const jc = await seed.seedJobCard({ sheets: 800 });
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  // The job's main request is its demand, made with the card: approved, never raised by hand
  const mr = rowsOf(await raviApi.get(`/inventory/material-requisition/by-job-card/${jc.id}`)).find((m) => /^JMD-/.test(m.requisitionNo));
  const mrId = idOf(mr);
  const line = await jobCardPaperLine(raviApi, jc.id);

  await test.step("API: a main MR for the job is refused: its demand is that", async () => {
    for (const items of [[line], [{ itemType: "other", itemName: "Second glue", quantity: 1, unit: "Kg" }]]) {
      const res = await raviApi.try.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, requestingDepartment: "production", requiredDate: day(10), items });
      expect(res.status).toBe(400);
      expect(res.message).toBe("A Job Card's MR is made by its Create MR button on Job Card Scheduling");
    }
  });
  const page = await team.page("requester");
  await test.step("MR page → Create ▸ Supplementary MR: the form says the Job Card already has its MR", async () => {
    // The Job Card's "Ask extra material" opens this form
    await page.goto(`/admin/inventory/material-requisition/new?jobCardId=${jc.id}`);
    await expect(page.getByText(`This Job Card already has ${mr.requisitionNo}`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("From Job Card · enter the extra quantity")).toBeVisible();
  });
  await test.step("100 extra sheets as 'Extra requirement': refused, the message gives the 800 needed and what is asked", async () => {
    await page.getByPlaceholder("Qty").first().fill("100");
    await page.getByRole("button", { name: "Select reason" }).click();
    await page.getByRole("menuitem", { name: "Extra requirement" }).click();
    await page.getByPlaceholder("e.g. 300 sheets spoiled in make-ready on the press").fill("customer added 100 cartons");
    await page.getByRole("button", { name: "Select Department" }).click();
    await page.getByRole("menuitem", { name: /Production/ }).first().click();
    await page.getByRole("button", { name: "Save as Draft" }).click();
    await expect(toast(page, `Job Card ${jc.jobCardNo} needs 800 sheets of paper.`)).toBeVisible();
    await expect(toast(page, "Raise a supplementary MR for wastage if more sheets are really needed.")).toBeVisible();
    const mrs = rowsOf(await raviApi.get(`/inventory/material-requisition/by-job-card/${jc.id}`));
    expect(mrs.filter((m) => m.mrType === "supplementary")).toHaveLength(0);
  });
  await test.step("The same 100 sheets as Wastage: saved as a supplementary MR linked to the main MR", async () => {
    await page.getByRole("button", { name: "Extra requirement" }).click();
    await page.getByRole("menuitem", { name: /Wastage/ }).click();
    await page.getByRole("button", { name: "Save as Draft" }).click();
    await expect(page).toHaveURL(/\/material-requisition\/[0-9a-f]{24}$/, { timeout: 15_000 });
    const supp = await raviApi.get(`/inventory/material-requisition/${page.url().split("/").pop()}`);
    expect(supp).toMatchObject({ mrType: "supplementary", mrStatus: "draft", supplementaryReason: { category: "wastage" } });
    expect(String(supp.parentRequisition?._id || supp.parentRequisition)).toBe(mrId);
    expect(supp.items.map((l) => [l.itemName, l.quantity, l.unit])).toEqual([[line.itemName, 100, "Sheets"]]);
    await expect(pillOf(page)).toHaveText("Draft");
    await expect(page.getByText(`Supplementary to ${mr.requisitionNo}`)).toBeVisible();
  });
});
