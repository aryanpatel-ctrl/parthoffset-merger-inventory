/**
 * Break tests: a phone (390 × 844). The main document pages, lists and create forms must not scroll sideways,
 * and the head's action buttons must be inside the screen and work.
 */
import { test, expect, pillOf, day, idOf, headOf, headBtn } from "../journey/support";
import { draftMr, pendingMr, approvedMr, quotedRfq, pendingCs, pendingQcGrn, supplierOf, scrollOverflow, notWhite } from "./helpers";

test.use({ actionTimeout: 15_000, viewport: { width: 390, height: 844 } });

const phone = async (browser, token) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  return { ctx, page: await ctx.newPage() };
};

/** Overflow and off-screen head buttons of a page */
const measure = async (page) => {
  await page.waitForLoadState("networkidle");
  await notWhite(page);
  const { scrollWidth, innerWidth } = await scrollOverflow(page);
  const off = await headOf(page).getByRole("button").evaluateAll((els, w) => els.filter((e) => e.offsetParent !== null).map((e) => {
    const r = e.getBoundingClientRect();
    return { name: (e.getAttribute("aria-label") || e.textContent || "").trim(), left: Math.round(r.left), right: Math.round(r.right) };
  }).filter((b) => b.left < 0 || b.right > w + 1), innerWidth).catch(() => []);
  // The widest elements sticking out (to name the culprit)
  const wide = scrollWidth > innerWidth ? await page.evaluate((w) => [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > w + 1 && getComputedStyle(e).position !== "fixed")
    .filter((e) => !e.closest("table, [role=table], .chakra-table__container") || e.matches("table"))
    .slice(0, 4).map((e) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}.${String(e.className).split(" ")[0]} right=${Math.round(e.getBoundingClientRect().right)}`), innerWidth) : [];
  return { scrollWidth, innerWidth, off, wide };
};

test("phone: document pages in their main statuses — no sideways scroll, head buttons on screen", async ({ browser, seed, team, admin }) => {
  test.setTimeout(300_000);
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const store = await team.api("storekeeper");
  const A = await supplierOf(admin, "Phone Alpha Co");
  const mrDraft = await draftMr(ravi, "Phone draft glue");
  const mrPending = await pendingMr(ravi, "Phone pending glue");
  const mrApproved = await approvedMr(ravi, asha, "Phone glue", 20, { send: true });
  const { rfqId } = await quotedRfq(bharat, mrApproved, "Phone glue", 10, [A], [10]);
  const { csId } = await pendingCs({ admin, requester: ravi, approver: asha, buyer: bharat }, "Phone cs");
  const poDraft = idOf(await bharat.post("/inventory/purchase-order", { supplier: A, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Phone board with a fairly long descriptive item name 300 GSM", quantity: 10, unit: "Kg", rate: 10 }] }));
  const { grnId, poId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Phone qc glue");
  const urls = {
    "MR draft": `/admin/inventory/material-requisition/${mrDraft}`,
    "Review pending": `/admin/inventory/review/${mrPending}`,
    "RFQ compare": `/admin/inventory/vendor-rfq/${rfqId}`,
    "Quotation Review": `/admin/inventory/quotation-review/${csId}`,
    "PO draft": `/admin/inventory/purchase-order/${poDraft}`,
    "PO sent": `/admin/inventory/purchase-order/${poId}`,
    "GRN pending QC": `/admin/inventory/grn/${grnId}`,
    "QC pending": `/admin/inventory/quality-check/${grnId}`,
  };
  const { ctx, page } = await phone(browser, seed.token);
  const bad = {};
  for (const [name, url] of Object.entries(urls)) {
    await page.goto(url);
    await expect(pillOf(page)).toBeVisible();
    const m = await measure(page);
    if (m.scrollWidth > m.innerWidth || m.off.length) bad[name] = m;
  }
  await ctx.close();
  expect(bad, "pages that scroll sideways or hide head buttons off screen at 390 px").toEqual({});
});

test("phone: lists and create forms — no sideways scroll", async ({ browser, seed }) => {
  test.setTimeout(240_000);
  const { ctx, page } = await phone(browser, seed.token);
  const bad = {};
  for (const url of ["material-requisition", "review", "vendor-rfq", "purchase-order", "grn", "quality-check", "material-issue", "material-requisition/new", "gate-entry/create", "stock-adjustment/new", "stock-transfer/create"]) {
    await page.goto(`/admin/inventory/${url}`);
    const m = await measure(page);
    if (m.scrollWidth > m.innerWidth) bad[url] = m;
  }
  await ctx.close();
  expect(bad, "lists / forms that scroll sideways at 390 px").toEqual({});
});

test("phone: the requester submits his MR (Edit → Submit for approval) and the approver approves it from the phone", async ({ browser, team }) => {
  const ravi = await team.user("requester");
  const raviApi = await team.api("requester");
  const asha = await team.user("approver");
  const mrId = await draftMr(raviApi, "Phone submit glue", 6);
  const r = await phone(browser, ravi.token);
  await r.page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(r.page, "Edit").tap();
  await headBtn(r.page, "Submit for approval").tap();
  await expect(pillOf(r.page)).toHaveText("Submitted for approval");
  await r.ctx.close();
  const a = await phone(browser, asha.token);
  await a.page.goto(`/admin/inventory/review/${mrId}`);
  await headBtn(a.page, "Edit").tap();
  await a.page.getByRole("button", { name: "Approve Phone submit glue" }).tap();
  await headBtn(a.page, "Submit decision").tap();
  await a.page.getByRole("alertdialog").getByRole("button", { name: "Submit" }).tap();
  await expect.poll(async () => (await raviApi.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("approved");
  await a.ctx.close();
});

test("phone: the inspector completes QC from the phone", async ({ browser, team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Phone tap glue");
  const isha = await team.user("inspector");
  const { ctx, page } = await phone(browser, isha.token);
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  await page.getByRole("button", { name: "Accept all Phone tap glue" }).tap();
  await headBtn(page, "Complete QC").tap();
  await expect.poll(async () => (await admin.get(`/inventory/grn/${grnId}`)).grnStatus).toBe("qc_passed");
  await ctx.close();
});

test("phone: the document's status can be read (the pill's label, or its tooltip after a tap)", async ({ browser, team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Phone pill glue");
  const { ctx, page } = await phone(browser, seed.token);
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  const pill = pillOf(page);
  await expect(pill).toBeVisible();
  const label = (await pill.innerText()).trim();
  if (!label) {
    await pill.tap();
    await page.waitForTimeout(800);
    const tip = await page.getByRole("tooltip").allTextContents();
    expect(tip.join(" "), "on a phone the head pill is a bare dot: a tap shows no status").toContain("Pending QC");
  }
  await ctx.close();
});
