/**
 * Break tests: people with limited rights poke at pages and buttons. Pages outside a role show the 403 page; a
 * read-only person sees no live action on any document; a right taken away while a page is open is refused by the
 * server and the screen does not pretend it worked; a forbidden call made straight from the browser is refused.
 */
import { test, expect, pillOf, day, idOf, headOf, headBtn, sentPo, toastTexts, API } from "../journey/support";
import { draftMr, pendingMr, approvedMr, quotedRfq, draftRfq, pendingQcGrn, supplierOf } from "./helpers";

test.use({ actionTimeout: 15_000 });
const FORBIDDEN = "You don't have access to this page";

/** Enabled action buttons in the document head, plus enabled items of its Actions menu */
const liveActions = async (page) => {
  const head = headOf(page);
  await expect(page.locator("[data-indicator]").first()).toBeVisible({ timeout: 15_000 });
  const names = await head.getByRole("button").evaluateAll((els) => els.filter((e) => e.offsetParent !== null && !e.disabled).map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim()));
  const out = names.filter((n) => n && !/^(View |Open |Print|Copy|Share|Back|Previous|Next|Download)/.test(n) && n !== "Actions");
  if (names.includes("Actions")) {
    await head.getByRole("button", { name: "Actions" }).click();
    const items = await page.getByRole("menuitem").evaluateAll((els) => els.filter((e) => !e.disabled && e.getAttribute("aria-disabled") !== "true").map((e) => e.textContent.trim()));
    await page.keyboard.press("Escape");
    out.push(...items.filter((i) => !/^(Print|Download|Copy|PDF|View)/i.test(i)).map((i) => `Actions › ${i}`));
  }
  return out;
};

test("Viewer (read-only) on documents in every status: no live action anywhere", async ({ team, admin, seed }) => {
  test.setTimeout(240_000);
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const store = await team.api("storekeeper");
  const isha = await team.api("inspector");
  const mohan = await team.api("storeManager");
  const A = await supplierOf(admin, "Viewer Alpha Co");
  const docs = {};
  docs.draftMr = `/admin/inventory/material-requisition/${await draftMr(ravi, "Viewer draft glue")}`;
  docs.pendingMr = `/admin/inventory/material-requisition/${await pendingMr(ravi, "Viewer pending glue")}`;
  const mrId = await approvedMr(ravi, asha, "Viewer glue", 20, { send: true });
  docs.approvedMr = `/admin/inventory/material-requisition/${mrId}`;
  docs.draftRfq = `/admin/inventory/vendor-rfq/${await draftRfq(bharat, mrId, "Viewer glue", 5, [A])}`;
  docs.quotedRfq = `/admin/inventory/vendor-rfq/${(await quotedRfq(bharat, mrId, "Viewer glue", 10, [A], [10])).rfqId}`;
  docs.draftPo = `/admin/inventory/purchase-order/${idOf(await bharat.post("/inventory/purchase-order", { supplier: A, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Viewer board", quantity: 10, unit: "Kg", rate: 10 }] }))}`;
  const { grnId, poId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Viewer qc glue", { ordered: 100, received: 60 });
  docs.sentPo = `/admin/inventory/purchase-order/${poId}`;
  docs.pendingGrn = `/admin/inventory/grn/${grnId}`;
  docs.pendingQc = `/admin/inventory/quality-check/${grnId}`;
  const { grnId: g2 } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Viewer rej glue", { ordered: 100, received: 50 });
  await isha.post(`/inventory/grn/${g2}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 40, rejectedQty: 10, rejectionReasonCode: "poor_surface" }] });
  docs.passedQc = `/admin/inventory/quality-check/${g2}`;
  await mohan.post(`/inventory/grn/${g2}/post`);
  docs.postedGrn = `/admin/inventory/grn/${g2}`;
  const prId = idOf((await admin.get(`/inventory/grn/${g2}`)).purchaseReturn);
  docs.purchaseReturn = `/admin/inventory/purchase-return/${prId}`;

  const viewer = await team.page("viewer");
  const offered = {};
  for (const [name, url] of Object.entries(docs)) {
    await viewer.goto(url);
    const live = await liveActions(viewer);
    if (live.length) offered[name] = live;
  }
  expect(offered, "buttons a read-only person can press").toEqual({});
});

test("Create forms outside the role: the 403 page, not the form (viewer)", async ({ team }) => {
  const viewer = await team.page("viewer");
  const open = [];
  for (const url of ["material-requisition/new", "purchase-order/new", "grn/new", "gate-entry/create", "stock-adjustment/new", "material-issue/new", "stock-transfer/create", "vendor-rfq/new"]) {
    await viewer.goto(`/admin/inventory/${url}`);
    await viewer.waitForLoadState("networkidle");
    const blocked = await viewer.getByRole("heading", { name: FORBIDDEN }).count();
    if (!blocked) {
      const save = await viewer.getByRole("button", { name: /^(Save|Save as Draft|Save Draft|Record at gate|Send to QC|Create)/ }).evaluateAll((els) => els.filter((e) => e.offsetParent !== null && !e.disabled).map((e) => e.textContent.trim()));
      open.push(`${url} (enabled: ${save.join(", ") || "none"})`);
    }
  }
  expect(open, "create forms the viewer can open").toEqual([]);
});

test("Pages outside the role: requester → PO / QC / GRN / Quotation Review; storekeeper → Review / RFQ; inspector → PO", async ({ team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const { grnId, poId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Outside glue");
  const ravi = await team.api("requester");
  const mrId = await pendingMr(ravi, "Outside mr glue");
  const cases = [
    ["requester", `/admin/inventory/purchase-order/${poId}`], ["requester", `/admin/inventory/quality-check/${grnId}`], ["requester", `/admin/inventory/grn/${grnId}`],
    ["requester", "/admin/inventory/quotation-review"], ["storekeeper", `/admin/inventory/review/${mrId}`], ["storekeeper", "/admin/inventory/vendor-rfq"],
    ["inspector", `/admin/inventory/purchase-order/${poId}`],
  ];
  const open = [];
  for (const [job, url] of cases) {
    const p = await team.page(job);
    await p.goto(url);
    await p.waitForLoadState("networkidle");
    if (!(await p.getByRole("heading", { name: FORBIDDEN }).count())) open.push(`${job} ${url}`);
  }
  expect(open).toEqual([]);
});

test("Right taken away while the PO page is open: Send is refused by the server, the page still says Draft", async ({ team, admin, control }) => {
  const bharat = await team.api("buyer");
  const supplier = await supplierOf(admin, "Revoke PO Co");
  const poId = idOf(await bharat.post("/inventory/purchase-order", { supplier, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Revoke board", quantity: 10, unit: "Kg", rate: 10 }] }));
  const p = await team.page("buyer");
  await p.goto(`/admin/inventory/purchase-order/${poId}`);
  await headBtn(p, "Edit").click();
  await control.grant((await team.user("buyer")).id, ["purchaseOrder_send", "purchaseOrder_approve", "purchaseOrder_update"], { remove: true });
  await headBtn(p, "Send to supplier…").click();
  const dialog = p.getByRole("dialog", { name: /Send the PO to/ });
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await dialog.getByRole("button", { name: "Mark as sent" }).click();
  }
  await p.waitForTimeout(1500);
  expect((await admin.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe("draft");
  expect((await toastTexts(p)).join(" ")).toMatch(/permission|not allowed|cannot|could not/i);
  await expect(pillOf(p)).not.toHaveText("Sent to supplier");
});

test("Right taken away while the QC page is open: Complete QC refused, the page still says Pending QC", async ({ team, admin, seed, control }) => {
  const store = await team.api("storekeeper");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Revoke qc glue");
  const p = await team.page("inspector");
  await p.goto(`/admin/inventory/quality-check/${grnId}`);
  await p.getByRole("button", { name: "Accept all Revoke qc glue" }).click();
  await control.grant((await team.user("inspector")).id, ["grn_qc"], { remove: true });
  await headBtn(p, "Complete QC").click();
  await p.waitForTimeout(1500);
  expect((await admin.get(`/inventory/grn/${grnId}`)).grnStatus).toBe("pending_qc");
  expect((await toastTexts(p)).join(" ")).toMatch(/permission|not allowed|cannot|could not/i);
  await expect(pillOf(p)).toHaveText("Pending QC");
});

test("Forbidden calls fired from the viewer's own browser (fetch with his token): all refused 403, nothing changes", async ({ team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const isha = await team.api("inspector");
  const { grnId, poId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Fetch glue");
  const ravi = await team.api("requester");
  const mrId = await pendingMr(ravi, "Fetch mr glue");
  const viewer = await team.page("viewer");
  await viewer.goto(`/admin/inventory/grn/${grnId}`);
  const calls = [
    ["POST", `/admin/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] }],
    ["POST", `/admin/inventory/grn/${grnId}/cancel`, { reason: "viewer wants it gone" }],
    ["POST", `/admin/inventory/purchase-order/${poId}/cancel`, { reason: "viewer wants it gone" }],
    ["POST", `/admin/inventory/material-requisition/${mrId}/approve`, { comment: "viewer approves" }],
    ["DELETE", `/admin/inventory/material-requisition/${mrId}`, undefined],
    ["PUT", `/admin/inventory/purchase-order/${poId}`, { contactPerson: "viewer" }],
  ];
  const results = await viewer.evaluate(async ({ calls, api }) => {
    const token = window.localStorage.getItem("admin_accessToken");
    const out = [];
    for (const [method, path, body] of calls) {
      const r = await fetch(`${api}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      out.push([method, path, r.status]);
    }
    return out;
  }, { calls, api: API });
  expect(results.filter(([, , s]) => s !== 403)).toEqual([]);
  expect((await admin.get(`/inventory/grn/${grnId}`)).grnStatus).toBe("pending_qc");
  expect((await admin.get(`/inventory/purchase-order/${poId}`)).poStatus).not.toBe("cancelled");
  expect((await admin.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("pending_approval");
  void isha; void sentPo;
});

test("Buyer on a Quotation Review: no Select / Send for PO buttons (reviewer's job)", async ({ team, admin }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const A = await supplierOf(admin, "Buyer CS Alpha");
  const mrId = await approvedMr(ravi, asha, "Buyer cs glue", 10, { send: true });
  const { rfqId } = await quotedRfq(bharat, mrId, "Buyer cs glue", 10, [A], [10]);
  const csId = idOf(await bharat.post(`/inventory/rfq/${rfqId}/send-for-review`, {}));
  const p = await team.page("buyer");
  await p.goto(`/admin/inventory/quotation-review/${csId}`);
  await expect(pillOf(p)).toHaveText("Pending review");
  await expect(p.getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Send for PO" })).toHaveCount(0);
});

test("Viewer who reaches the New MR form and saves: refused by the server with a clear message, no MR made", async ({ team, admin }) => {
  const viewer = await team.page("viewer");
  await viewer.goto("/admin/inventory/material-requisition/new");
  // Wait for the permissions and the page to load before deciding whether the form opened
  await viewer.waitForLoadState("networkidle");
  test.skip(await viewer.getByRole("heading", { name: FORBIDDEN }).count() > 0, "the form is closed to the viewer");
  await viewer.getByRole("button", { name: "Why buy in advance?" }).click();
  await viewer.getByRole("menuitem", { name: "Safety stock" }).click();
  await viewer.getByRole("button", { name: "Select Department" }).click();
  await viewer.getByRole("menuitem", { name: "Printing" }).click();
  await viewer.getByRole("textbox", { name: "Required Date" }).fill(new Date(Date.now() + 10 * 864e5).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" }));
  await viewer.locator(".chakra-form-control", { hasText: "Item Type" }).locator("[aria-haspopup]").click({ force: true }); // the shared multi-select draws its label over the box: a real click lands on that
  await viewer.getByRole("menuitem", { name: "Other" }).click();
  await viewer.keyboard.press("Escape");
  const row = viewer.getByRole("tabpanel").getByRole("row").nth(1);
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Viewer made glue");
  await row.getByRole("spinbutton", { name: "Qty" }).fill("3");
  await viewer.getByRole("button", { name: "Save as Draft" }).click();
  await viewer.waitForTimeout(1500);
  const mrs = (await admin.get("/inventory/material-requisition", { limit: 50 }));
  expect((Array.isArray(mrs) ? mrs : mrs.data || []).filter((m) => m.items?.[0]?.itemName === "Viewer made glue")).toHaveLength(0);
  expect((await toastTexts(viewer)).join(" ")).toMatch(/permission/i);
  await expect(viewer).toHaveURL(/material-requisition\/new/);
});
